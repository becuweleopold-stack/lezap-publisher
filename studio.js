(function () {
  "use strict";
  var ZS = window.ZS;
  var $ = function (id) { return document.getElementById(id); };
  var LOCAL_PREVIEW = (location.protocol === "file:" || location.hostname === "localhost") && location.hash === "#preview";
  var PRIVACY_LABELS = {
    PUBLIC_TO_EVERYONE: "Everyone",
    MUTUAL_FOLLOW_FRIENDS: "Friends",
    FOLLOWER_OF_CREATOR: "Followers",
    SELF_ONLY: "Only me",
  };
  var MAX_BYTES = 64 * 1024 * 1024;
  var MUSIC_URL = "https://www.tiktok.com/legal/page/global/music-usage-confirmation/en";
  var BC_URL = "https://www.tiktok.com/legal/page/global/bc-policy/en";

  var state = { session: null, creator: null, file: null, duration: null, busy: false, objectUrl: null };

  // ---------- session ----------
  function loadSession() {
    try {
      var s = JSON.parse(sessionStorage.getItem("zs_session") || "null");
      if (s && s.access_token && s.expires_at > Date.now() + 30000) return s;
    } catch (e) {}
    sessionStorage.removeItem("zs_session");
    return null;
  }

  function api(path, body, extraHeaders, method) {
    if (LOCAL_PREVIEW) return Promise.resolve(fakeApi(path));
    var headers = Object.assign({ Authorization: "Bearer " + state.session.access_token }, extraHeaders || {});
    var opts = { method: method || "POST", headers: headers };
    if (body instanceof Blob) { opts.body = body; }
    else { headers["Content-Type"] = "application/json"; opts.body = JSON.stringify(body || {}); }
    return fetch(ZS.API + path, opts).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401) { signOut(true); throw new Error("Your TikTok session has expired. Please connect again."); }
        return d;
      });
    });
  }

  function tiktokError(d) {
    var e = d && d.error;
    if (!e || e.code === "ok") return null;
    var map = {
      spam_risk_too_many_posts: "You have reached TikTok's daily posting limit. Please try again tomorrow.",
      spam_risk_user_banned_from_posting: "TikTok does not allow this account to post right now.",
      reached_active_user_cap: "TikTok's daily limit for this app has been reached. Please try again later.",
      unaudited_client_can_only_post_to_private_accounts: "This app can currently post only to private accounts. Set your account to private in TikTok, or choose “Send to my TikTok inbox”.",
      privacy_level_option_mismatch: "This visibility option is not available for your account. Please choose another one.",
      access_token_invalid: "Your TikTok session has expired. Please connect again.",
      scope_not_authorized: "Zap Studio is missing a permission. Please disconnect and connect again.",
      rate_limit_exceeded: "Too many requests. Please wait a minute and try again.",
    };
    return map[e.code] || ("TikTok returned an error: " + (e.message || e.code));
  }

  // ---------- connect / disconnect ----------
  function randomState() {
    var a = new Uint8Array(24);
    crypto.getRandomValues(a);
    return Array.prototype.map.call(a, function (b) { return ("0" + b.toString(16)).slice(-2); }).join("");
  }

  function appEnv() {
    var e = new URLSearchParams(location.search).get("env");
    if (e === "sandbox" || e === "production") sessionStorage.setItem("zs_env", e);
    return sessionStorage.getItem("zs_env") === "sandbox" ? "sandbox" : "production";
  }

  function login() {
    var s = randomState();
    sessionStorage.setItem("zs_state", s);
    var q = new URLSearchParams({
      client_key: appEnv() === "sandbox" ? ZS.SANDBOX_CLIENT_KEY : ZS.CLIENT_KEY,
      scope: ZS.SCOPES,
      response_type: "code",
      redirect_uri: ZS.REDIRECT_URI,
      state: s,
    });
    location.href = "https://www.tiktok.com/v2/auth/authorize/?" + q.toString();
  }

  function signOut(silent) {
    var s = state.session;
    sessionStorage.removeItem("zs_session");
    state.session = null;
    if (s && !silent && !LOCAL_PREVIEW) {
      fetch(ZS.API + "/api/revoke", { method: "POST", headers: { Authorization: "Bearer " + s.access_token, "Content-Type": "application/json" }, body: JSON.stringify({ env: s.env || "production" }) }).catch(function () {});
    }
    showConnect();
  }

  function showConnect() {
    $("app").classList.add("hide");
    $("connect").classList.remove("hide");
  }

  // ---------- creator info ----------
  function loadCreator() {
    return api("/api/creator").then(function (d) {
      var err = tiktokError(d);
      var c = d && d.data;
      if (err || !c) {
        state.creator = null;
        showCannotPost(err || "We could not read your TikTok posting settings. Please try again later.");
        return null;
      }
      state.creator = c;
      hideCannotPost();
      applyCreator(c);
      return c;
    });
  }

  function applyCreator(c) {
    $("nick").textContent = c.creator_nickname ? c.creator_nickname + (c.creator_username ? " (@" + c.creator_username + ")" : "") : "@" + (c.creator_username || "");
    if (c.creator_avatar_url) { $("avatar").src = c.creator_avatar_url; $("avatar").alt = c.creator_nickname || ""; }

    var sel = $("privacy");
    var current = sel.value;
    while (sel.options.length > 1) sel.remove(1);
    (c.privacy_level_options || []).forEach(function (v) {
      var o = document.createElement("option");
      o.value = v;
      o.textContent = PRIVACY_LABELS[v] || v;
      sel.appendChild(o);
    });
    sel.value = (c.privacy_level_options || []).indexOf(current) >= 0 ? current : "";

    setInteraction("Comment", c.comment_disabled);
    setInteraction("Duet", c.duet_disabled);
    setInteraction("Stitch", c.stitch_disabled);
    $("interHint").classList.toggle("hide", !(c.comment_disabled || c.duet_disabled || c.stitch_disabled));

    var max = Number(c.max_video_post_duration_sec);
    $("maxDur").textContent = max ? "Your account can post videos up to " + formatDur(max) + "." : "";
    syncBranded();
    validateFile();
  }

  function setInteraction(name, disabled) {
    var box = $("allow" + name);
    box.disabled = !!disabled;
    if (disabled) box.checked = false;
    $("ck" + name).classList.toggle("off", !!disabled);
    $("ck" + name).title = disabled ? name + " is turned off in your TikTok settings." : "";
  }

  function showCannotPost(msg) { $("cannotPost").textContent = msg; $("cannotPost").classList.remove("hide"); update(); }
  function hideCannotPost() { $("cannotPost").classList.add("hide"); }

  // ---------- video ----------
  function formatDur(s) {
    s = Math.round(s);
    var m = Math.floor(s / 60), r = s % 60;
    return m ? m + " min" + (r ? " " + r + " s" : "") : r + " s";
  }
  function formatSize(b) { return (b / 1024 / 1024).toFixed(1) + " MB"; }

  function onFile() {
    var f = $("file").files[0];
    state.file = null; state.duration = null;
    $("fileErr").classList.add("hide");
    if (state.objectUrl) { URL.revokeObjectURL(state.objectUrl); state.objectUrl = null; }
    var ph = $("ph");
    ph.textContent = "Your video preview will appear here.";
    ph.classList.remove("has");
    $("vmeta").textContent = "";
    if (!f) return update();
    if (!/^video\/(mp4|quicktime|webm)$/.test(f.type)) return fileError("Please choose an MP4, MOV or WebM video.");
    if (f.size > MAX_BYTES) return fileError("This file is " + formatSize(f.size) + ". The maximum is 64 MB.");

    state.objectUrl = URL.createObjectURL(f);
    var v = document.createElement("video");
    v.src = state.objectUrl;
    v.controls = true;
    v.playsInline = true;
    v.preload = "metadata";
    v.addEventListener("loadedmetadata", function () {
      state.duration = v.duration;
      $("vmeta").textContent = f.name + " · " + formatDur(v.duration) + " · " + formatSize(f.size) + (v.videoWidth ? " · " + v.videoWidth + "×" + v.videoHeight : "");
      state.file = f;
      validateFile();
    });
    v.addEventListener("error", function () { fileError("This video cannot be read by your browser. Try an MP4 (H.264) file."); });
    ph.textContent = "";
    ph.classList.add("has");
    ph.appendChild(v);
  }

  function fileError(msg) {
    state.file = null;
    $("fileErr").textContent = msg;
    $("fileErr").classList.remove("hide");
    update();
  }

  function validateFile() {
    if (!state.file || !state.creator) return update();
    var max = Number(state.creator.max_video_post_duration_sec);
    if (max && state.duration > max + 0.5) {
      fileError("This video lasts " + formatDur(state.duration) + ". Your account can post videos up to " + formatDur(max) + ".");
      return;
    }
    $("fileErr").classList.add("hide");
    update();
  }

  // ---------- form state ----------
  function mode() { return document.querySelector('input[name="mode"]:checked').value; }

  function syncBranded() {
    var branded = $("branded").checked && $("cc").checked;
    var selfOpt = $("privacy").querySelector('option[value="SELF_ONLY"]');
    if (selfOpt) {
      selfOpt.disabled = branded;
      selfOpt.title = branded ? "Branded content visibility cannot be set to private." : "";
      selfOpt.textContent = branded ? "Only me (not available for branded content)" : PRIVACY_LABELS.SELF_ONLY;
    }
    var priv = $("privacy").value;
    var lockBranded = priv === "SELF_ONLY";
    $("branded").disabled = lockBranded;
    $("ckBranded").classList.toggle("off", lockBranded);
    $("ckBranded").title = lockBranded ? "Branded content visibility cannot be set to private." : "";
    if (lockBranded) $("branded").checked = false;
    $("privHint").textContent = lockBranded && $("cc").checked ? "Branded content visibility cannot be set to private. Choose another visibility to select Branded content." : "";
    $("privHint").classList.toggle("hide", !$("privHint").textContent);
  }

  function update() {
    var m = mode();
    $("directBlocks").classList.toggle("hide", m !== "direct");
    $("inboxNote").classList.toggle("hide", m !== "inbox");
    $("count").textContent = $("title").value.length;

    var cc = $("cc").checked;
    $("ccOpts").classList.toggle("show", cc);
    var yb = cc && $("yourBrand").checked, bc = cc && $("branded").checked;
    var label = bc ? "Your video will be labeled as “Paid partnership”." : yb ? "Your video will be labeled as “Promotional content”." : "";
    $("ccLabel").textContent = label;
    $("ccLabel").classList.toggle("hide", !label);
    var needChoice = m === "direct" && cc && !yb && !bc;
    $("ccNeed").classList.toggle("hide", !needChoice);

    // Declaration directly above the button.
    var decl = $("decl");
    decl.textContent = "";
    decl.appendChild(document.createTextNode(m === "inbox" ? "By sending, you agree to TikTok's " : "By posting, you agree to TikTok's "));
    if (m === "direct" && bc) {
      decl.appendChild(link(BC_URL, "Branded Content Policy"));
      decl.appendChild(document.createTextNode(" and "));
    }
    decl.appendChild(link(MUSIC_URL, "Music Usage Confirmation"));
    decl.appendChild(document.createTextNode("."));

    var btn = $("publishBtn");
    btn.textContent = m === "inbox" ? "Send to inbox" : "Post";
    var why = "";
    if (!state.creator) why = "TikTok does not allow posting from this account right now.";
    else if (!state.file) why = "Choose a video to continue.";
    else if (m === "direct" && !$("privacy").value) why = "Select who can view this video.";
    else if (needChoice) why = "You need to indicate if your content promotes yourself, a third party, or both.";
    btn.disabled = !!why || state.busy;
    $("pubWrap").title = needChoice ? "You need to indicate if your content promotes yourself, a third party, or both." : "";
    $("why").textContent = state.busy ? "" : why;
  }

  function link(href, text) {
    var a = document.createElement("a");
    a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer"; a.textContent = text;
    return a;
  }

  // ---------- publish ----------
  function setStep(n, cls) {
    for (var i = 1; i <= 4; i++) {
      var li = $("st" + i);
      li.className = i < n ? "done" : i === n ? cls || "now" : "";
    }
  }

  function stMsg(text, kind) {
    var p = $("stMsg");
    p.className = "note" + (kind ? " " + kind : "");
    p.textContent = text;
    if (!text) p.classList.add("hide");
  }

  function finish(ok, text) {
    state.busy = false;
    stMsg(text, ok ? "" : "err");
    $("againBtn").classList.remove("hide");
    update();
  }

  function publish(ev) {
    ev.preventDefault();
    update();
    if ($("publishBtn").disabled) return;
    var m = mode();
    state.busy = true;
    update();
    $("status").classList.add("show");
    $("againBtn").classList.add("hide");
    stMsg("");
    setStep(1);

    // Re-check the latest creator info right before posting.
    loadCreator()
      .then(function (c) {
        if (!c) throw new Error($("cannotPost").textContent);
        if (m === "direct" && (c.privacy_level_options || []).indexOf($("privacy").value) < 0) throw new Error("This visibility option is no longer available. Please choose again.");
        var body = { mode: m, video_size: state.file.size };
        if (m === "direct") {
          var cc = $("cc").checked;
          body.title = $("title").value;
          body.privacy_level = $("privacy").value;
          body.disable_comment = !$("allowComment").checked;
          body.disable_duet = !$("allowDuet").checked;
          body.disable_stitch = !$("allowStitch").checked;
          body.brand_organic_toggle = cc && $("yourBrand").checked;
          body.brand_content_toggle = cc && $("branded").checked;
        }
        return api("/api/init", body);
      })
      .then(function (d) {
        var err = tiktokError(d);
        if (err) throw new Error(err);
        var publishId = d.data && d.data.publish_id, uploadUrl = d.data && d.data.upload_url;
        if (!publishId || !uploadUrl) throw new Error("TikTok did not accept the upload. Please try again.");
        setStep(2);
        var f = state.file;
        return api("/api/upload", f, {
          "X-Upload-Url": uploadUrl,
          "Content-Range": "bytes 0-" + (f.size - 1) + "/" + f.size,
          "Content-Type": f.type,
        }, "PUT").then(function (u) {
          if (!u || !u.ok) throw new Error("The upload to TikTok failed. Please try again.");
          setStep(3);
          return poll(publishId, m, 0);
        });
      })
      .catch(function (e) {
        var cur = [1, 2, 3].filter(function (i) { return $("st" + i).className === "now"; })[0] || 1;
        setStep(cur, "fail");
        finish(false, e.message || "Something went wrong. Please try again.");
      });
  }

  function poll(id, m, n) {
    return api("/api/status", { publish_id: id }).then(function (d) {
      var err = tiktokError(d);
      if (err) throw new Error(err);
      var s = d.data && d.data.status;
      if (s === "PUBLISH_COMPLETE") { setStep(5); return finish(true, "Your video is posted. It can take a few minutes to appear on your profile."); }
      if (s === "SEND_TO_USER_INBOX") { setStep(5); return finish(true, "Sent! Open TikTok and check your inbox notifications to finish and post your draft."); }
      if (s === "FAILED") throw new Error("TikTok could not process this video (" + ((d.data && d.data.fail_reason) || "unknown reason") + ").");
      if (n >= 75) { setStep(5); return finish(true, "TikTok is still processing your video. It will appear on your profile when it's ready."); }
      return new Promise(function (r) { setTimeout(r, 4000); }).then(function () { return poll(id, m, n + 1); });
    });
  }

  function reset() {
    $("form").reset();
    $("file").value = "";
    onFile();
    $("status").classList.remove("show");
    syncBranded();
    update();
    loadCreator();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  // ---------- local preview data (file:// or localhost with #preview only) ----------
  function fakeApi(path) {
    if (path === "/api/creator") return { data: { creator_nickname: "Le Zap de Vice City", creator_username: "lezapdevicecity", creator_avatar_url: "assets/img/icon-512.png", privacy_level_options: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "SELF_ONLY"], comment_disabled: false, duet_disabled: false, stitch_disabled: true, max_video_post_duration_sec: 600 }, error: { code: "ok" } };
    return { data: {}, error: { code: "ok" } };
  }

  // ---------- boot ----------
  function boot() {
    appEnv();
    $("loginBtn").addEventListener("click", login);
    $("logoutBtn").addEventListener("click", function () { signOut(false); });
    $("file").addEventListener("change", onFile);
    $("form").addEventListener("submit", publish);
    $("againBtn").addEventListener("click", reset);
    ["title", "privacy", "allowComment", "allowDuet", "allowStitch", "yourBrand", "branded", "cc"].forEach(function (id) {
      $(id).addEventListener(id === "title" ? "input" : "change", function () { syncBranded(); update(); });
    });
    document.querySelectorAll('input[name="mode"]').forEach(function (r) { r.addEventListener("change", update); });

    if (!LOCAL_PREVIEW && /REPLACE_ME/.test(ZS.API)) {
      $("setupNote").textContent = "The Studio is being set up. Please come back in a few minutes.";
      $("setupNote").classList.remove("hide");
      return;
    }

    if (appEnv() === "sandbox") {
      document.title = "Studio (Sandbox) – Zap Studio";
      document.querySelectorAll("h1").forEach(function (h) { var b = document.createElement("span"); b.className = "env-badge"; b.textContent = "Sandbox"; h.appendChild(b); });
    }

    state.session = LOCAL_PREVIEW ? { access_token: "x" } : loadSession();
    if (!state.session) return showConnect();
    $("app").classList.remove("hide");
    update();
    loadCreator().catch(function (e) { showCannotPost(e.message); });
  }

  boot();
})();
