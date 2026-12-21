/* Crumb for Outlook: the reading-pane add-in (manifest at /addins/outlook/manifest.xml).
 * Shows what the sender's account asked for in Crumb, and logs the email as a
 * new request or adds it to one. It is served by Crumb itself, so it calls
 * Crumb's REST API v2 on the same origin. The person's Crumb API key is kept
 * in Outlook's roaming settings for their mailbox, never in the page.
 * Text from Crumb and from the email is set with textContent only. */
(function () {
  "use strict";
  var root = document.getElementById("app");
  var mail = null;
  var KEY = "crumbApiKey";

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

  function settings() { return Office.context.roamingSettings; }
  function apiKey() { return settings().get(KEY) || ""; }

  function api(method, path, body) {
    return fetch("/api/v2" + path, {
      method: method,
      headers: Object.assign({ Authorization: "Bearer " + apiKey() }, body ? { "Content-Type": "application/json" } : {}),
      body: body ? JSON.stringify(body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok) { var e = new Error(json.error || "http_" + res.status); e.code = json.error || (res.status === 401 ? "unauthorized" : ""); throw e; }
        return json;
      });
    });
  }

  function errorText(err) {
    switch (err && err.code) {
      case "unauthorized": return "Crumb didn't accept this API key.";
      case "forbidden": return "This Crumb key can't log requests. Use a key with write access.";
      case "account_required": return "Crumb can't tell the account from a personal email address. Forward it from a work address, or log it in Crumb.";
      case "not_found": return "That request isn't in Crumb.";
      case "sender_required": return "This email has no sender address.";
      default: return "Crumb didn't answer. Try again in a moment.";
    }
  }

  var dollars = function (n) { return n >= 1000 ? "$" + Math.round(n / 1000) + "k" : "$" + Math.round(n); };

  // ── Sign in: paste a Crumb API key (Settings > API keys) ──
  function showKeyForm(message) {
    root.textContent = "";
    var input = el("input", { type: "password", placeholder: "crumb_sk_…", "aria-label": "Crumb API key", autocomplete: "off" });
    var btn = el("button", { type: "button", text: "Save key" });
    var note = el("p", { class: "err" });
    btn.addEventListener("click", function () {
      var v = input.value.trim();
      if (!/^crumb_sk_[A-Za-z0-9_-]{8,}$/.test(v)) { note.textContent = "That doesn't look like a Crumb API key."; return; }
      btn.disabled = true;
      settings().set(KEY, v);
      settings().saveAsync(function () { load(); });
    });
    root.appendChild(el("h2", { text: "Connect to Crumb" }));
    root.appendChild(el("label", {}, [document.createTextNode("API key, from Crumb Settings > API keys"), input]));
    root.appendChild(el("div", { class: "row" }, [btn]));
    if (message) note.textContent = message;
    root.appendChild(note);
    input.focus();
  }

  function forgetKey() {
    settings().remove(KEY);
    settings().saveAsync(function () { showKeyForm(); });
  }

  function requestRow(r) {
    return el("li", { class: "req" }, [
      el("div", { class: "row between" }, [
        el("a", { href: r.url || "#", target: "_blank", rel: "noopener noreferrer", text: r.title }),
        r.from_this_email ? el("span", { class: "pill green", text: "This email" }) : null,
      ]),
      el("div", { class: "row small muted" }, [
        el("span", { class: "mono", text: r.short_id }),
        el("span", { class: "pill" + (r.status === "shipped" ? " green" : r.status === "planned" || r.status === "progress" ? " blue" : ""), text: r.status_label }),
        el("span", { text: r.accounts_asking + (r.accounts_asking === 1 ? " account" : " accounts") }),
        r.arr_at_stake_usd != null ? el("span", { text: dollars(r.arr_at_stake_usd) + " ARR" }) : null,
      ]),
    ]);
  }

  function render(data, note) {
    root.textContent = "";
    var acct = data.account || {};
    root.appendChild(el("div", { class: "row between" }, [
      el("span", { class: "acct", text: acct.name || "Unknown account" }),
      el("span", { class: "pill", text: acct.matched ? "In Crumb" : "New account" }),
    ]));
    root.appendChild(el("div", { class: "small muted", text: mail.name ? mail.name + " · " + mail.email : mail.email }));
    if (note) root.appendChild(el("p", { class: "ok", text: note }));

    root.appendChild(el("h2", { text: data.requests.length ? "Requests" : "No requests yet" }));
    if (data.requests.length) root.appendChild(el("ul", {}, data.requests.slice(0, 8).map(requestRow)));

    var panel = el("div", {});
    root.appendChild(el("div", { class: "row" }, [
      el("button", { type: "button", text: "New request", on: { click: function () { showNew(panel); } } }),
      el("button", { type: "button", class: "ghost", text: "Add to a request", on: { click: function () { showAdd(panel); } } }),
    ]));
    root.appendChild(panel);
    root.appendChild(el("a", { class: "link", text: "Use a different API key", on: { click: forgetKey } }));
  }

  function log(body, panel, btn) {
    btn.disabled = true;
    var payload = Object.assign({ message_url: mail.url, sender_email: mail.email, sender_name: mail.name || undefined }, body);
    api("POST", "/outlook/feedback", payload).then(function (r) {
      return load(r.added_to_existing ? "Added to " + r.short_id + "." : "Logged as " + r.short_id + ".");
    }, function (err) {
      btn.disabled = false;
      panel.appendChild(el("p", { class: "err", text: errorText(err) }));
    });
  }

  function showNew(panel) {
    panel.textContent = "";
    var type = el("select", { "aria-label": "Type" }, [
      el("option", { value: "idea", text: "Idea" }),
      el("option", { value: "bug", text: "Bug" }),
      el("option", { value: "question", text: "Question" }),
    ]);
    var title = el("input", { maxlength: "200" });
    title.value = mail.subject || "";
    var body = el("textarea", {});
    body.value = mail.body || "";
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
              log({ type: it.type === "bug" || it.type === "question" ? it.type : "idea", title: mail.subject || it.title, body: mail.body || "", add_to: it.short_id }, panel, btn);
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
    if (!apiKey()) return showKeyForm();
    if (!mail) { root.textContent = ""; root.appendChild(el("p", { class: "muted", text: "Open an email to see its sender in Crumb." })); return; }
    var qs = "?message_url=" + encodeURIComponent(mail.url) + "&sender_email=" + encodeURIComponent(mail.email);
    return api("GET", "/outlook/requests" + qs).then(function (data) { render(data, note); }, function (err) {
      if (err.code === "unauthorized") return showKeyForm(errorText(err));
      root.textContent = "";
      root.appendChild(el("p", { class: "err", text: errorText(err) }));
    });
  }

  // The Outlook on the web link for this message (the same one a person gets
  // from "Open in new window"), so Crumb can link back to the email.
  function messageUrl(item) {
    var id = Office.context.mailbox.convertToRestId(item.itemId, Office.MailboxEnums.RestVersion.v2_0);
    var host = Office.context.mailbox.userProfile.accountType === "consumer" ? "outlook.live.com" : "outlook.office.com";
    return "https://" + host + "/mail/deeplink/read/" + encodeURIComponent(id);
  }

  function readItem() {
    var item = Office.context.mailbox.item;
    if (!item || !item.from) { mail = null; return Promise.resolve(); }
    return new Promise(function (resolve) {
      item.body.getAsync(Office.CoercionType.Text, function (res) {
        var text = res.status === Office.AsyncResultStatus.Succeeded ? String(res.value || "") : "";
        mail = {
          url: messageUrl(item),
          email: String(item.from.emailAddress || "").toLowerCase(),
          name: item.from.displayName || "",
          subject: item.subject || "",
          // The newest part of the thread is what the customer is asking now.
          body: text.split(/\r?\n(?:-{2,}|_{5,}|From: |On .{5,80} wrote:)/)[0].trim().slice(0, 4000),
        };
        resolve();
      });
    });
  }

  Office.onReady(function () {
    readItem().then(function () { load(); });
    // Pinned pane: follow the email the person opens next.
    if (Office.context.mailbox.addHandlerAsync) {
      Office.context.mailbox.addHandlerAsync(Office.EventType.ItemChanged, function () {
        root.textContent = "";
        root.appendChild(el("p", { class: "muted", text: "Loading…" }));
        readItem().then(function () { load(); });
      });
    }
  });
})();
