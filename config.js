// Public configuration of Zap Studio (no secrets here).
window.ZS = Object.freeze({
  CLIENT_KEY: "awoa8r2llmc4de4i",
  // Sandbox app ("Test Zap"), used with studio.html?env=sandbox for testing and demos.
  SANDBOX_CLIENT_KEY: "sbawl73nt9vcy5jdm1",
  REDIRECT_URI: "https://becuweleopold-stack.github.io/lezap-publisher/callback.html",
  SCOPES: "user.info.basic,video.publish,video.upload",
  // URL of the Cloudflare Worker in /worker (set after `wrangler deploy`).
  API: "https://zap-studio-api.becuweleopold.workers.dev",
});
