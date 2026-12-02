(function () {
  "use strict";
  var p = new URLSearchParams(location.search);
  var code = p.get("code");
  var state = p.get("state");
  var err = p.get("error");
  var $ = function (id) { return document.getElementById(id); };
  // Remove the code from the address bar and history.
  history.replaceState(null, "", location.pathname);

  function fail(text) {
    $("title").textContent = "Connection not completed";
    $("msg").textContent = text;
    $("back").classList.remove("hide");
  }

  var expected = null;
  try { expected = sessionStorage.getItem("zs_state"); sessionStorage.removeItem("zs_state"); } catch (e) {}

  if (err) return fail("TikTok did not authorize the connection (" + err + "). You can try again from the Studio.");
  if (!code) return fail("No authorization code was received.");

  // Started from the web Studio: verify state, then exchange the code on our relay.
  if (expected) {
    if (state !== expected) return fail("Security check failed (state mismatch). Please try again from the Studio.");
    fetch(window.ZS.API + "/api/token", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: code, env: sessionStorage.getItem("zs_env") === "sandbox" ? "sandbox" : "production" }),
    })
      .then(function (r) { return r.json(); })
      .then(function (d) {
        if (!d || !d.access_token) throw new Error((d && d.error_description) || (d && d.error) || "token");
        sessionStorage.setItem("zs_session", JSON.stringify({
          access_token: d.access_token,
          open_id: d.open_id,
          env: sessionStorage.getItem("zs_env") === "sandbox" ? "sandbox" : "production",
          expires_at: Date.now() + (Number(d.expires_in) || 3600) * 1000,
        }));
        location.replace("studio.html");
      })
      .catch(function (e) { fail("We could not finish the connection with TikTok. Please try again." + (e && e.message && e.message !== "token" ? " (" + e.message + ")" : "")); });
    return;
  }

  // Started from Zap Studio desktop: show the code so it can be pasted there.
  $("title").textContent = "Authorized";
  $("msg").textContent = "Copy this code and paste it into Zap Studio desktop:";
  $("code").textContent = code;
  $("code").classList.remove("hide");
})();
