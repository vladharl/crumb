/* Crumb for Chrome and Edge: the toolbar popup.
 * Takes the page you're on (and any text you selected) as customer feedback:
 * shows what that customer already asked for in Crumb, then logs it as a new
 * request or adds it to one. Calls Crumb's REST API v2 with your API key,
 * which stays in this browser's extension storage.
 * Text from pages and from Crumb is set with textContent only. */
(function () {
  "use strict";
  var root = document.getElementById("app");
  var cfg = { url: "", key: "" };
  var page = { url: "", title: "", selection: "", emails: [] };
  if (/[?&]window=1/.test(location.search)) document.body.classList.add("window");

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
    return fetch(cfg.url + "/api/v2" + path, {
      method: method,
      headers: Object.assign({ Authorization: "Bearer " + cfg.key }, body ? { "Content-Type": "application/json" } : {}),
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
      case "account_required": return "Add the customer's work email or their company, so Crumb knows the account.";
      case "bad_page_url": return "Crumb can only link to https pages. Open the feedback on its https page.";
      case "not_found": return "That request isn't in Crumb.";
      default: return "Crumb didn't answer. Check the address in settings, or try again.";
    }
  }

  var dollars = function (n) { return n >= 1000 ? "$" + Math.round(n / 1000) + "k" : "$" + Math.round(n); };

  // ── Settings: Crumb's address and an API key ──
  function originOf(v) {
    try {
      var u = new URL(v.trim());
      if (u.protocol !== "https:" && !(u.protocol === "http:" && u.hostname === "localhost")) return null;
      return u.origin;
    } catch (e) { return null; }
  }

  function showSettings(message) {
    root.textContent = "";
    var url = el("input", { type: "url", placeholder: "https://crumb-app.example.com", "aria-label": "Crumb address", autocomplete: "off" });
    url.value = cfg.url;
    var key = el("input", { type: "password", placeholder: "crumb_sk_…", "aria-label": "Crumb API key", autocomplete: "off" });
    var note = el("p", { class: "err", text: message || "" });
    var btn = el("button", { type: "button", text: "Save" });
    btn.addEventListener("click", function () {
      var origin = originOf(url.value);
      var k = key.value.trim() || cfg.key;
      if (!origin) { note.textContent = "Use your Crumb address, starting with https://."; return; }
      if (!/^crumb_sk_[A-Za-z0-9_-]{8,}$/.test(k)) { note.textContent = "That doesn't look like a Crumb API key."; return; }
      // Ask for access to this one Crumb address only.
      chrome.permissions.request({ origins: [origin + "/*"] }, function (granted) {
        if (!granted) { note.textContent = "Crumb needs access to " + origin + " to send feedback there."; return; }
        cfg = { url: origin, key: k };
        chrome.storage.local.set({ crumbUrl: origin, crumbKey: k }, function () { start(); });
      });
    });
    root.appendChild(el("h2", { text: "Connect to Crumb" }));
    root.appendChild(el("label", {}, [document.createTextNode("Crumb address"), url]));
    root.appendChild(el("label", {}, [document.createTextNode("API key, from Crumb Settings > API keys"), key]));
    root.appendChild(el("div", { class: "row" }, [btn]));
    root.appendChild(note);
    (cfg.url ? key : url).focus();
  }

  // ── The page: its link, title, selection and any email addresses ──
  function readPage() {
    return new Promise(function (resolve) {
      chrome.storage.session.get("pending", function (got) {
        var p = got && got.pending;
        chrome.storage.session.remove("pending");
        chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
          var tab = tabs && tabs[0];
          var base = { url: (p && p.url) || (tab && tab.url) || "", title: (p && p.title) || (tab && tab.title) || "", selection: (p && p.selection) || "", emails: [] };
          if (!tab || !/^https:/.test(tab.url || "")) return resolve(base);
          chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: function () {
              var sel = String(window.getSelection ? window.getSelection() : "").trim();
              var text = sel || "";
              var found = [];
              var re = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
              (text.match(re) || []).forEach(function (e) { found.push(e); });
              document.querySelectorAll('a[href^="mailto:"]').forEach(function (a) {
                var e = decodeURIComponent(a.getAttribute("href").slice(7).split("?")[0]);
                if (e) found.push(e);
              });
              return { selection: sel.slice(0, 8000), emails: found.slice(0, 20) };
            },
          }, function (res) {
            var r = res && res[0] && res[0].result;
            if (r) {
              if (!base.selection) base.selection = r.selection;
              base.emails = r.emails;
            }
            resolve(base);
          });
        });
      });
    });
  }

  function requestRow(r) {
    return el("li", { class: "req" }, [
      el("div", { class: "row between" }, [
        el("a", { href: r.url || "#", target: "_blank", rel: "noopener noreferrer", text: r.title }),
        r.from_this_page ? el("span", { class: "pill green", text: "This page" }) : null,
      ]),
      el("div", { class: "row small muted" }, [
        el("span", { class: "mono", text: r.short_id }),
        el("span", { class: "pill" + (r.status === "shipped" ? " green" : r.status === "planned" || r.status === "progress" ? " blue" : ""), text: r.status_label }),
        el("span", { text: r.accounts_asking + (r.accounts_asking === 1 ? " account" : " accounts") }),
        r.arr_at_stake_usd != null ? el("span", { text: dollars(r.arr_at_stake_usd) + " ARR" }) : null,
      ]),
    ]);
  }

  // ── The main view ──
  function showMain(note) {
    root.textContent = "";
    var emails = Array.from(new Set(page.emails.map(function (e) { return e.toLowerCase(); })));
    var email = el("input", { type: "email", placeholder: "Customer's email", "aria-label": "Customer's email", list: "crumb-emails", autocomplete: "off" });
    email.value = emails[0] || "";
    var list = el("datalist", { id: "crumb-emails" }, emails.map(function (e) { return el("option", { value: e }); }));
    var company = el("input", { placeholder: "Company (optional)", "aria-label": "Company" });
    var found = el("div", {});
    var timer = null;

    function lookUp() {
      clearTimeout(timer);
      timer = setTimeout(function () {
        var e = email.value.trim(), c = company.value.trim();
        found.textContent = "";
        if (!e && !c) return;
        var qs = "?page_url=" + encodeURIComponent(page.url) + (e ? "&customer_email=" + encodeURIComponent(e) : "") + (c ? "&organization=" + encodeURIComponent(c) : "");
        api("GET", "/extension/requests" + qs).then(function (data) {
          found.textContent = "";
          var acct = data.account || {};
          found.appendChild(el("div", { class: "row between" }, [
            el("span", { class: "acct", text: acct.name || "Unknown account" }),
            el("span", { class: "pill", text: acct.matched ? "In Crumb" : "New account" }),
          ]));
          if (data.requests.length) {
            found.appendChild(el("h2", { text: "Already asked" }));
            found.appendChild(el("ul", {}, data.requests.slice(0, 5).map(requestRow)));
          }
        }, function (err) {
          if (err.code === "unauthorized") return showSettings(errorText(err));
          found.appendChild(el("p", { class: "err", text: errorText(err) }));
        });
      }, 300);
    }
    email.addEventListener("input", lookUp);
    company.addEventListener("input", lookUp);

    var type = el("select", { "aria-label": "Type" }, [
      el("option", { value: "idea", text: "Idea" }),
      el("option", { value: "bug", text: "Bug" }),
      el("option", { value: "question", text: "Question" }),
    ]);
    var title = el("input", { maxlength: "200", "aria-label": "Title" });
    var firstLine = (page.selection.split(/\n/).find(function (l) { return l.trim(); }) || "").trim();
    title.value = (firstLine.length > 6 && firstLine.length < 120 ? firstLine : page.title || "").slice(0, 200);
    var body = el("textarea", { "aria-label": "What they need" });
    body.value = page.selection;
    var msg = el("p", { class: "err" });

    function send(extra, btn) {
      msg.textContent = "";
      if (!title.value.trim()) { msg.textContent = "Add a title."; return; }
      btn.disabled = true;
      api("POST", "/extension/feedback", Object.assign({
        page_url: page.url, customer_email: email.value.trim(), organization: company.value.trim() || undefined,
        type: type.value, title: title.value.trim(), body: body.value.trim(),
      }, extra)).then(function (r) {
        showDone(r);
      }, function (err) {
        btn.disabled = false;
        msg.textContent = errorText(err);
      });
    }

    var logBtn = el("button", { type: "button", text: "Log request" });
    logBtn.addEventListener("click", function () { send({}, logBtn); });
    var addPanel = el("div", {});
    var addBtn = el("button", { type: "button", class: "ghost", text: "Add to a request" });
    addBtn.addEventListener("click", function () { showAdd(addPanel, send); });

    if (note) root.appendChild(el("p", { class: "ok", text: note }));
    root.appendChild(el("div", { class: "row between" }, [
      el("span", { class: "small muted", text: page.url ? new URL(page.url).hostname : "No page" }),
      el("a", { class: "link", text: "Settings", on: { click: function () { showSettings(); } } }),
    ]));
    root.appendChild(el("label", {}, [document.createTextNode("Customer"), email, list]));
    root.appendChild(company);
    root.appendChild(found);
    root.appendChild(el("div", { class: "card" }, [
      el("label", {}, [document.createTextNode("Type"), type]),
      el("label", {}, [document.createTextNode("Title"), title]),
      el("label", {}, [document.createTextNode("What they need"), body]),
      el("div", { class: "row" }, [logBtn, addBtn]),
      addPanel,
      msg,
    ]));
    if (email.value) lookUp();
    (email.value ? title : email).focus();
  }

  function showAdd(panel, send) {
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
            btn.addEventListener("click", function () { send({ add_to: it.short_id }, btn); });
            list.appendChild(el("li", { class: "req" }, [
              el("div", { class: "row between" }, [el("span", { text: it.title }), btn]),
              el("div", { class: "row small muted" }, [el("span", { class: "mono", text: it.short_id }), el("span", { text: it.account })]),
            ]));
          });
          if (!list.childNodes.length) list.appendChild(el("li", { class: "muted small", text: "Nothing matches." }));
        }, function (err) { list.appendChild(el("li", { class: "err", text: errorText(err) })); });
      }, 250);
    });
    panel.appendChild(q);
    panel.appendChild(list);
    q.focus();
  }

  function showDone(r) {
    root.textContent = "";
    root.appendChild(el("p", { class: "ok", text: (r.added_to_existing ? "Added to " : "Logged as ") + r.short_id + (r.account ? " for " + r.account : "") + "." }));
    if (r.url) root.appendChild(el("a", { class: "link", href: r.url, target: "_blank", rel: "noopener noreferrer", text: "Open in Crumb" }));
    root.appendChild(el("p", { class: "small muted", text: "The customer isn't emailed. Follow up where you found it." }));
  }

  function start() {
    chrome.storage.local.get(["crumbUrl", "crumbKey"], function (got) {
      cfg = { url: got.crumbUrl || "", key: got.crumbKey || "" };
      if (!cfg.url || !cfg.key) return showSettings();
      readPage().then(function (p) { page = p; showMain(); });
    });
  }
  start();
})();
