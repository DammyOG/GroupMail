export async function getGmailService(interactive = true) {
  return new Promise((resolve, reject) => {
    chrome.identity.getAuthToken({ interactive }, (token) => {
      if (chrome.runtime.lastError || !token) {
        reject(
          new Error(chrome.runtime.lastError?.message || "User is not signed in.")
        );
      } else {
        resolve(token);
      }
    });
  });
}

// Gmail caps a single list call at 500 ids, so anything larger has to be
// paged. Returns at most `limit` message ids (Infinity for all), newest
// first. `onPage` hears the running count, for long listings.
export async function getEmails(authToken, { query = "is:unread", limit = 50, onPage } = {}) {
  const messages = [];
  let pageToken = null;

  do {
    const params = new URLSearchParams({
      q: query,
      maxResults: String(Math.min(500, limit - messages.length)),
    });
    if (pageToken) params.set("pageToken", pageToken);

    const response = await fetch(
      `https://www.googleapis.com/gmail/v1/users/me/messages?${params}`,
      {
        headers: {
          Authorization: `Bearer ${authToken}`,
        },
      }
    );

    if (!response.ok) {
      throw new Error(`Failed to list emails: ${response.statusText}`);
    }

    const data = await response.json();
    messages.push(...(data.messages || []));
    pageToken = data.nextPageToken;
    if (onPage && pageToken) await onPage(messages.length);
  } while (pageToken && messages.length < limit);

  return messages.slice(0, limit);
}

// Clear the cached token
export async function clearToken() {
  return new Promise((resolve, reject) => {
    chrome.identity.clearAllCachedAuthTokens(() => {
      if (chrome.runtime.lastError) {
        reject(new Error("Failed to clear token"));
      } else {
        resolve();
      }
    });
  });
}

// Fetch user profile
export async function fetchUserProfile(token) {
  const apiUrl =
    "https://people.googleapis.com/v1/people/me?personFields=names";

  try {
    const response = await fetch(apiUrl, {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    });

    if (!response.ok) {
      throw new Error("Failed to fetch user profile");
    }

    const data = await response.json();
    const firstName = data.names?.[0]?.givenName || "";
    return firstName;
  } catch (error) {
    console.error("Error fetching user profile:", error);
    return ""; // The popup greets without a name
  }
}

// Fetches only what the classifier needs: sender, subject, and Gmail's
// own ~200-char snippet. `format=metadata` skips the base64 message
// bodies and attachment payloads entirely, which is by far the largest
// part of a `format=full` response.
export async function getEmailDetails(authToken, id) {
  const response = await fetch(
    `https://www.googleapis.com/gmail/v1/users/me/messages/${id}` +
      "?format=metadata&metadataHeaders=Subject&metadataHeaders=From",
    {
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(`Failed to fetch email ${id}: ${response.statusText}`);
  }

  const message = await response.json();
  const headers = message.payload?.headers || [];

  // Gmail is not guaranteed to preserve header name casing.
  const header = (name) =>
    headers.find((h) => h.name.toLowerCase() === name)?.value?.trim() || "";

  return {
    id,
    from: header("from") || "Unknown Sender",
    subject: header("subject") || "",
    snippet: message.snippet || "",
    // Includes Gmail's own tab (CATEGORY_PROMOTIONS etc.), a strong hint,
    // and any GroupMail label the user moved the email into.
    labelIds: message.labelIds || [],
  };
}

// Fetch the full label list once. Callers that need to resolve many
// label names (a whole batch job) should call this once and cache the
// result instead of re-fetching per email.
export async function listLabels(authToken) {
  const response = await fetch(
    "https://www.googleapis.com/gmail/v1/users/me/labels",
    {
      headers: {
        Authorization: `Bearer ${authToken}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(`Failed to fetch labels: ${response.statusText}`);
  }

  const data = await response.json();
  return data.labels || [];
}

export async function createLabel(authToken, labelName, color) {
  const createResponse = await fetch(
    "https://www.googleapis.com/gmail/v1/users/me/labels",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        name: labelName, // Label name must be unique
        labelListVisibility: "labelShow",
        messageListVisibility: "show",
        ...(color ? { color } : {}),
      }),
    }
  );

  if (!createResponse.ok) {
    // statusText is empty over HTTP/2, so the status code and Gmail's own
    // message are the only useful diagnostics here.
    const body = await createResponse.text();
    const error = new Error(
      `Failed to create label "${labelName}" (HTTP ${createResponse.status}): ${body}`
    );

    // Gmail answers 409 when the label already exists — either the user
    // made it by hand or a concurrent job won the race. Callers can
    // recover from that by looking the existing label up.
    error.alreadyExists = createResponse.status === 409;

    // 400 on label creation means Gmail will not accept this name at all
    // — most often because it collides with a reserved system label such
    // as Spam, Important or Inbox. Retrying cannot help; callers should
    // route these emails somewhere else instead.
    error.nameRejected = createResponse.status === 400;

    throw error;
  }

  return createResponse.json();
}

// Applies one label to many messages in a single request, instead of one
// modify call per email. Gmail caps batchModify at 1000 ids per call and
// returns 204 No Content on success.
export async function addLabelToEmails(authToken, emailIds, labelId) {
  if (emailIds.length === 0) return;

  const response = await fetch(
    "https://www.googleapis.com/gmail/v1/users/me/messages/batchModify",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        ids: emailIds,
        addLabelIds: [labelId],
      }),
    }
  );

  if (!response.ok) {
    throw new Error(
      `Failed to label ${emailIds.length} email(s): ${response.statusText}`
    );
  }
}

// Every message id carrying a label, newest first, up to `limit`.
export async function listMessageIdsByLabel(authToken, labelId, limit = 500) {
  const ids = [];
  let pageToken;
  do {
    const params = new URLSearchParams({ labelIds: labelId, maxResults: String(Math.min(500, limit - ids.length)) });
    if (pageToken) params.set("pageToken", pageToken);
    const response = await fetch(`https://www.googleapis.com/gmail/v1/users/me/messages?${params}`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    if (!response.ok) throw new Error(`Failed to list emails for a label (HTTP ${response.status})`);
    const data = await response.json();
    ids.push(...(data.messages || []).map((m) => m.id));
    pageToken = data.nextPageToken;
  } while (pageToken && ids.length < limit);
  return ids;
}

export async function removeLabelFromEmails(authToken, emailIds, labelId) {
  for (let i = 0; i < emailIds.length; i += 1000) {
    const response = await fetch("https://www.googleapis.com/gmail/v1/users/me/messages/batchModify", {
      method: "POST",
      headers: { Authorization: `Bearer ${authToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ ids: emailIds.slice(i, i + 1000), removeLabelIds: [labelId] }),
    });
    if (!response.ok) throw new Error(`Failed to remove a label (HTTP ${response.status})`);
  }
}

export async function deleteLabel(authToken, labelId) {
  const response = await fetch(`https://www.googleapis.com/gmail/v1/users/me/labels/${labelId}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${authToken}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Failed to delete a label (HTTP ${response.status})`);
  }
}

// How many emails carry a label (Gmail keeps the count on the label).
export async function getLabelCount(authToken, labelId) {
  const response = await fetch(`https://www.googleapis.com/gmail/v1/users/me/labels/${labelId}`, {
    headers: { Authorization: `Bearer ${authToken}` },
  });
  if (!response.ok) return null;
  const data = await response.json();
  return data.messagesTotal ?? null;
}
