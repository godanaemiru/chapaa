(function () {
  var data = window.JARIBIO_DEMO || [];

  var LABEL = {
    success: "Payment succeeds",
    user_cancelled: "Customer cancels",
    insufficient_funds: "Not enough balance",
    timeout: "Customer never answers",
    duplicate_callback: "Callback arrives twice",
    delayed_callback: "Callback arrives late",
    early_callback: "Callback beats the response",
  };

  var PUSH = "POST /mpesa/stkpush/v1/processrequest";
  var ANSWER = "jaribio answers 200, ResponseCode \"0\"";

  function timeline(s) {
    var cb = "jaribio POSTs the result to your CallBackURL";
    switch (s.scenario) {
      case "timeout":
        return [["0 ms", PUSH], ["0 ms", ANSWER], ["never", "no callback is sent"]];
      case "duplicate_callback":
        return [["0 ms", PUSH], ["0 ms", ANSWER], ["+2 s", cb], ["+2.25 s", "the same callback again"]];
      case "delayed_callback":
        return [["0 ms", PUSH], ["0 ms", ANSWER], ["+90 s", cb]];
      case "early_callback":
        return [["0 ms", PUSH], ["0 ms", "jaribio POSTs the result to your CallBackURL"], ["then", "jaribio answers 200, ResponseCode \"0\""]];
      default:
        return [["0 ms", PUSH], ["0 ms", ANSWER], ["+2 s", cb]];
    }
  }

  function pretty(value) {
    // Keep each { "Name": ..., "Value": ... } pair on one line so the receipt stays short.
    return JSON.stringify(value, null, 2).replace(/\{\s+("Name": [^\n]+),\s+("Value": [^\n]+?)\s+\}/g, "{ $1, $2 }");
  }

  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function renderReceipt(box, s, animate) {
    box.replaceChildren();
    box.appendChild(el("h3", null, "jaribio"));
    box.appendChild(el("p", "sub", "STK Push to " + s.phone));
    box.appendChild(el("hr"));

    var dl = el("dl");
    timeline(s).forEach(function (row) {
      dl.appendChild(el("dt", null, row[0]));
      dl.appendChild(el("dd", row[0] === "never" ? "none" : null, row[1]));
    });
    box.appendChild(dl);
    box.appendChild(el("hr"));

    if (s.callbacks.length === 0) {
      box.appendChild(el("p", "label", "Your server receives nothing. If it asks later, STK Query says:"));
      var q = el("pre");
      q.textContent = pretty({ ResultCode: s.query.ResultCode, ResultDesc: s.query.ResultDesc });
      box.appendChild(q);
    } else {
      var note = s.callbacks.length > 1 ? "Your CallBackURL receives this twice, identical:" : "Your CallBackURL receives:";
      box.appendChild(el("p", "label", note));
      var pre = el("pre");
      pre.textContent = pretty(s.callbacks[0].body);
      box.appendChild(pre);
    }

    box.appendChild(el("p", "foot", "Real output from a jaribio run, shown at default timings."));

    box.classList.remove("printing");
    if (animate) {
      void box.offsetWidth;
      box.classList.add("printing");
    }
  }

  var keys = document.getElementById("keys");
  var receipt = document.getElementById("receipt");
  if (keys && receipt && data.length) {
    data.forEach(function (s, i) {
      var li = el("li");
      var b = el("button");
      b.type = "button";
      b.setAttribute("aria-pressed", i === 0 ? "true" : "false");
      b.appendChild(el("span", null, s.phone));
      b.appendChild(el("span", null, LABEL[s.scenario] || s.scenario));
      b.addEventListener("click", function () {
        keys.querySelectorAll("button").forEach(function (x) { x.setAttribute("aria-pressed", "false"); });
        b.setAttribute("aria-pressed", "true");
        renderReceipt(receipt, s, true);
        if (window.matchMedia("(max-width: 900px)").matches) {
          var calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          receipt.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
        }
      });
      li.appendChild(b);
      keys.appendChild(li);
    });
    renderReceipt(receipt, data[0], false);
  }

  var copy = document.getElementById("copy");
  if (copy && navigator.clipboard) {
    copy.addEventListener("click", function () {
      navigator.clipboard.writeText("npx jaribio").then(function () {
        copy.textContent = "Copied";
        setTimeout(function () { copy.textContent = "Copy"; }, 1600);
      });
    });
  } else if (copy) {
    copy.hidden = true;
  }
})();
