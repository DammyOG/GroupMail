// How each of v1's 50 labels maps onto the new categories, used to score
// v1's own answers against the new labeled test set. Several v1 labels
// (Priority, To-Do, Follow-Up, Deadlines, Random) describe urgency rather
// than a topic and map to nothing, so they always count as wrong.

export const OLD_TO_NEW = {
  Banking: "Money", Bills: "Money", Finance: "Money", Taxes: "Money", Subscriptions: "Money",
  Investments: "Investing",
  Receipts: "Orders & Receipts", Shopping: "Orders & Receipts",
  Promotions: "Promotions", Coupons: "Promotions", "Scam Alerts": "Promotions", Junk: "Promotions",
  Newsletters: "Newsletters",
  "Job Applications": "Career", Work: "Career", Meetings: "Career", Applications: "Career",
  Education: "School & Learning", "Online Courses": "School & Learning", School: "School & Learning", University: "School & Learning",
  LinkedIn: "Social", "Social Media": "Social", Facebook: "Social", Twitter: "Social",
  "Security Alerts": "Accounts & Security", Updates: "Accounts & Security", "Customer Support": "Accounts & Security",
  Travel: "Travel", Flights: "Travel", Hotels: "Travel", "Car Rentals": "Travel",
  Entertainment: "Events & Fun", Events: "Events & Fun", Movies: "Events & Fun", Music: "Events & Fun", "Streaming Services": "Events & Fun",
  Healthcare: "Health & Insurance", Insurance: "Health & Insurance", "Medical Bills": "Health & Insurance", Appointments: "Health & Insurance",
  Personal: "Personal", Family: "Personal", Friends: "Personal",
  Tech: "Dev & Tech", "Software Updates": "Dev & Tech",
};

export const OLD_LABELS = [
  "Work", "Personal", "Family", "Friends", "Finance", "Banking", "Bills",
  "Investments", "Job Applications", "Taxes", "Shopping", "Receipts",
  "Promotions", "Coupons", "Newsletters", "Social Media", "LinkedIn",
  "Twitter", "Facebook", "Travel", "Flights", "Hotels", "Car Rentals",
  "Healthcare", "Medical Bills", "Appointments", "Insurance",
  "Subscriptions", "Entertainment", "Movies", "Music", "Streaming Services",
  "Online Courses", "Education", "School", "University", "Tech",
  "Software Updates", "Security Alerts", "Customer Support", "Junk",
  "Scam Alerts", "Priority", "To-Do", "Follow-Up", "Events", "Meetings",
  "Deadlines", "Updates", "Random",
];
