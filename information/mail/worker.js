// mail.capgov.workers.dev: a short address for the Department of Mail, which lives on the Bureau's site.
export default {
  fetch: () => Response.redirect("https://information.capgov.workers.dev/#mail", 302),
};
