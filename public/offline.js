/* Behavior for offline.html. Kept in its own file so the page's Content-Security-Policy can allow script-src 'self' only. */
(function () {
  var button = document.getElementById("retry");
  var status = document.getElementById("status");
  if (!button || !status) return;

  /** The page the member was trying to reach is the current URL (the worker answered it with this page). */
  function reload() {
    if (location.pathname === "/offline.html") location.replace("/home");
    else location.reload();
  }

  async function retry() {
    button.disabled = true;
    status.textContent = "Checking the connection.";
    try {
      // A HEAD request is never intercepted by the worker, so this reaches the network or fails.
      var response = await fetch("/offline.html", { method: "HEAD", cache: "no-store" });
      if (!response.ok) throw new Error("not ok");
      status.textContent = "Back online.";
      reload();
    } catch (error) {
      status.textContent = "Still offline. Check your connection and try again.";
      button.disabled = false;
      button.focus();
    }
  }

  button.addEventListener("click", retry);
  window.addEventListener("online", retry);
})();
