/* Crumb for Zendesk: ticket sidebar.
 * Shows what this ticket's customer asked for in Crumb, and logs the ticket
 * as a new request or adds it to one. Calls Crumb's REST API v2 through the
 * Zendesk proxy, so the API key (a secure setting) never reaches the browser.
 * Text from Crumb and from the ticket is set with textContent only. */
(function () {
  "use strict";
  var client = window.ZAFClient.init();
  var root = document.getElementById("app");
  var settings = null;
  var ticket = null;

  function el(tag, attrs, kids) {
    var n = document.createElement(tag);
    Object.keys(attrs || {}).forEach(function (k) {
      if (k === "text") n.textContent = attrs[k];
      else if (k === "on") Object.keys(attrs.on).forEach(function (e) { n.addEventListener(e, attrs.on[e]); });
      else n.setAttribute(k, attrs[k]);
    });
    (kids || []).forEach(function (c) { if (c) n.appendChild(c); });
    return n;
  }

  function api(method, path, body) {
    var base = String(settings.crumbUrl || "").replace(/\/+$/, "");
    return client.request({
      url: base + "/api/v2" + path,
      type: method,
      contentType: "application/json",
      headers: { Authorization: "Bearer {{setting.apiKey}}" },
      secure: true,
      data: body ? JSON.stringify(body) : undefined,
    });
  }

  function errorText(err) {
    var code = err && err.responseJSON && err.responseJSON.error;
    switch (code) {
      case "unauthorized": return "Crumb didn't accept the API key. Ask an admin to check the app settings.";
      case "forbidden": return "This Crumb key can't log requests. Use a key with write access.";
      case "account_required": return "Add an organization to the ticket, or use a work email, so Crumb knows the account.";
      case "not_found": return "That request isn't in Crumb.";
      default: return "Crumb didn't answer. Try again in a moment.";
    }
  }

  var dollars = function (n) { return n >= 1000 ? "$" + Math.round(n / 1000) + "k" : "$" + Math.round(n); };

  function requestRow(r) {
    var meta = el("div", { class: "row small muted" }, [
      el("span", { class: "mono", text: r.short_id }),
      el("span", { class: "pill" + (r.status === "shipped" ? " green" : r.status === "planned" || r.status === "progress" ? " blue" : ""), text: r.status_label }),
      el("span", { text: r.accounts_asking + (r.accounts_asking === 1 ? " account" : " accounts") }),
      r.arr_at_stake_usd != null ? el("span", { text: dollars(r.arr_at_stake_usd) + " ARR" }) : null,
    ]);
    return el("li", { class: "req" }, [
      el("div", { class: "row between" }, [
        el("a", { href: r.url || "#", target: "_blank", rel: "noopener noreferrer", text: r.title }),
        r.from_this_ticket ? el("span", { class: "pill green", text: "This ticket" }) : null,
      ]),
      meta,
    ]);
  }

  function render(data, note) {
    root.textContent = "";
    var acct = data.account || {};
    root.appendChild(el("div", { class: "row between" }, [
      el("span", { class: "acct", text: acct.name || "Unknown account" }),
      el("span", { class: "pill", text: acct.matched ? "In Crumb" : "New account" }),
    ]));
    if (note) root.appendChild(el("p", { class: "ok", text: note }));

    root.appendChild(el("h2", { text: data.requests.length ? "Requests" : "No requests yet" }));
    if (data.requests.length) root.appendChild(el("ul", {}, data.requests.slice(0, 8).map(requestRow)));

    var panel = el("div", {});
    var newBtn = el("button", { type: "button", text: "New request", on: { click: function () { showNew(panel); } } });
    var addBtn = el("button", { type: "button", class: "ghost", text: "Add to a request", on: { click: function () { showAdd(panel); } } });
    root.appendChild(el("div", { class: "row" }, [newBtn, addBtn]));
    root.appendChild(panel);
    client.invoke("resize", { width: "100%", height: Math.min(900, document.body.scrollHeight + 40) + "px" });
  }

  function log(body, panel, btn) {
    btn.disabled = true;
    var payload = Object.assign({
      ticket_url: ticket.url, requester_email: ticket.email, requester_name: ticket.name,
      organization: ticket.org || undefined,
    }, body);
    api("POST", "/zendesk/feedback", payload).then(function (r) {
      return load(r.added_to_existing ? "Added to " + r.short_id + "." : "Logged as " + r.short_id + ".");
    }, function (err) {
      btn.disabled = false;
      panel.appendChild(el("p", { class: "err", text: errorText(err) }));
    });
  }

  function showNew(panel) {
    panel.textContent = "";
    var type = el("select", {}, [
      el("option", { value: "idea", text: "Idea" }),
      el("option", { value: "bug", text: "Bug" }),
      el("option", { value: "question", text: "Question" }),
    ]);
    var title = el("input", { value: ticket.subject || "", maxlength: "200" });
    title.value = ticket.subject || "";
    var body = el("textarea", {});
    body.value = ticket.description || "";
    var btn = el("button", { type: "button", text: "Log request" });
    btn.addEventListener("click", function () {
      if (!title.value.trim()) return;
      log({ type: type.value, title: title.value.trim(), body: body.value.trim() }, panel, btn);
    });
    panel.appendChild(el("div", { class: "card" }, [
      el("label", {}, [document.createTextNode("Type"), type]),
      el("label", {}, [document.createTextNode("Title"), title]),
      el("label", {}, [document.createTextNode("What they need"), body]),
      el("div", { class: "row" }, [btn]),
    ]));
    title.focus();
  }

  function showAdd(panel) {
    panel.textContent = "";
    var q = el("input", { placeholder: "Search requests", "aria-label": "Search requests" });
    var list = el("ul", {});
    var timer = null;
    q.addEventListener("input", function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        var text = q.value.trim();
        list.textContent = "";
        if (text.length < 2) return;
        api("GET", "/items/search?limit=6&query=" + encodeURIComponent(text)).then(function (r) {
          list.textContent = "";
          (r.items || []).forEach(function (it) {
            var btn = el("button", { type: "button", class: "ghost", text: "Add" });
            btn.addEventListener("click", function () {
              log({ type: it.type === "bug" || it.type === "question" ? it.type : "idea", title: ticket.subject || it.title, body: ticket.description || "", add_to: it.short_id }, panel, btn);
            });
            list.appendChild(el("li", { class: "req" }, [
              el("div", { class: "row between" }, [el("span", { text: it.title }), btn]),
              el("div", { class: "row small muted" }, [el("span", { class: "mono", text: it.short_id }), el("span", { text: it.account })]),
            ]));
          });
          if (!list.childNodes.length) list.appendChild(el("li", { class: "muted small", text: "Nothing matches." }));
        }, function (err) { list.appendChild(el("li", { class: "err", text: errorText(err) })); });
      }, 250);
    });
    panel.appendChild(el("div", { class: "card" }, [q, list]));
    q.focus();
  }

  function load(note) {
    var qs = "?ticket_url=" + encodeURIComponent(ticket.url)
      + (ticket.email ? "&requester_email=" + encodeURIComponent(ticket.email) : "")
      + (ticket.org ? "&organization=" + encodeURIComponent(ticket.org) : "");
    return api("GET", "/zendesk/requests" + qs).then(function (data) { render(data, note); }, function (err) {
      root.textContent = "";
      root.appendChild(el("p", { class: "err", text: errorText(err) }));
    });
  }

  Promise.all([
    client.metadata(),
    client.get(["ticket.id", "ticket.subject", "ticket.description", "ticket.requester.email", "ticket.requester.name", "ticket.organization.name", "currentAccount.subdomain"]),
  ]).then(function (res) {
    settings = res[0].settings;
    var t = res[1];
    ticket = {
      url: "https://" + t["currentAccount.subdomain"] + ".zendesk.com/agent/tickets/" + t["ticket.id"],
      subject: t["ticket.subject"], description: t["ticket.description"],
      email: t["ticket.requester.email"], name: t["ticket.requester.name"],
      org: t["ticket.organization.name"],
    };
    return load();
  });
})();
