// mail.capgov.workers.dev: a short address for the Department of Mail, which lives on the Bureau's site.
// /to/<link> and /text/<link> are the links members give out from Home, and open there too.
export default {
  fetch(request) {
    const [, kind, link] = /^\/(to|text)\/([A-Za-z0-9_-]{16})\/?$/.exec(new URL(request.url).pathname) ?? [];
    return new Response(null, { status: 302, headers: { Location: `https://information.capgov.workers.dev/#${kind ? `${kind}-${link}` : "mail"}`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow" } });
  },
};
