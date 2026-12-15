// Dot Board client: every player moves one dot on a shared board. It runs inside Ownd's play page, takes
// play tokens from the Ownd SDK (window.ownd) and hands them to the Dot Board server, which only serves
// players whose tokens are valid. Plain JavaScript with no build step, so the folder can be zipped and uploaded.
(function () {
  "use strict";

  const canvas = document.getElementById("board");
  const status = document.getElementById("status");
  const ctx = canvas.getContext("2d");
  const serverUrl = document.querySelector('meta[name="dot-board-server"]').content;

  let ws = null;
  let me = null;
  let size = 16;
  let dots = [];

  function say(text) {
    status.textContent = text;
  }

  function colorOf(id) {
    let h = 0;
    for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
    return "hsl(" + (h % 360) + " 65% 45%)";
  }

  function draw() {
    const cell = canvas.width / size;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = "#ece6d8";
    for (let i = 1; i < size; i++) {
      ctx.beginPath();
      ctx.moveTo(i * cell, 0);
      ctx.lineTo(i * cell, canvas.height);
      ctx.moveTo(0, i * cell);
      ctx.lineTo(canvas.width, i * cell);
      ctx.stroke();
    }
    for (const d of dots) {
      const cx = (d.x + 0.5) * cell;
      const cy = (d.y + 0.5) * cell;
      ctx.fillStyle = colorOf(d.id);
      ctx.beginPath();
      ctx.arc(cx, cy, cell * 0.32, 0, Math.PI * 2);
      ctx.fill();
      if (d.id === me) {
        ctx.strokeStyle = "#1d1b17";
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(cx, cy, cell * 0.42, 0, Math.PI * 2);
        ctx.stroke();
        ctx.lineWidth = 1;
      }
    }
  }

  function connect(token) {
    say("Joining the board...");
    const socket = new WebSocket(serverUrl);
    ws = socket;
    socket.onopen = function () {
      // The token goes in the first message, never in the URL (URLs end up in logs).
      socket.send(JSON.stringify({ type: "hello", token: token }));
    };
    socket.onmessage = function (e) {
      const msg = JSON.parse(e.data);
      if (msg.type === "welcome") {
        me = msg.you;
        size = msg.size;
        say("You are the ringed dot. Arrow keys or tap to move.");
      }
      dots = msg.dots;
      draw();
    };
    socket.onclose = function (e) {
      if (ws !== socket) return;
      ws = null;
      dots = [];
      draw();
      if (e.code === 4402) say("Paused: the board waits until play resumes.");
      else if (e.code === 4409) say("You joined from another tab.");
      else say("Disconnected" + (e.reason ? " (" + e.reason + ")" : "") + ". Rejoining with the next play token...");
    };
  }

  function onToken(token) {
    if (!token) return; // no token right now: the server will let this one expire
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "token", token: token }));
    else if (!ws) connect(token);
  }

  function move(dx, dy) {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "move", dx: dx, dy: dy }));
  }

  const KEYS = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0], KeyW: [0, -1], KeyS: [0, 1], KeyA: [-1, 0], KeyD: [1, 0] };
  window.addEventListener("keydown", function (e) {
    const step = KEYS[e.code];
    if (!step) return;
    e.preventDefault();
    move(step[0], step[1]);
  });
  canvas.addEventListener("pointerdown", function (e) {
    const mine = dots.find(function (d) {
      return d.id === me;
    });
    if (!mine) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.floor(((e.clientX - rect.left) / rect.width) * size);
    const y = Math.floor(((e.clientY - rect.top) / rect.height) * size);
    move(Math.sign(x - mine.x), Math.sign(y - mine.y));
  });

  draw();
  if (!window.ownd || typeof window.ownd.onPlayToken !== "function") {
    say("Play this game on Ownd: it needs an Ownd play token to join the board.");
    return;
  }
  window.ownd.onPlayToken(onToken);
  const first = window.ownd.playToken();
  if (first) onToken(first);
  else say("Waiting for a play token...");
})();
