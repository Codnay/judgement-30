(() => {
  const $ = (id) => document.getElementById(id);

  const state = {
    roomCode: null,
    playerToken: null,
    game: null,
    ws: null,
    wsOpen: false,
    hint: null,
    reconnectTimer: null,
    pollTimer: null,
  };

  const STORAGE_NAME_KEY = "j30_player_name";
  const STORAGE_ROOM_PREFIX = "j30_token_";

  function showToast(msg) {
    const t = $("toast");
    t.textContent = msg;
    t.classList.remove("hidden");
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.add("hidden"), 2600);
  }

  function showView(name) {
    for (const v of ["landing", "lobby", "game"]) {
      $(`view-${v}`).classList.toggle("active", v === name);
    }
  }

  async function api(url, opts = {}) {
    const res = await fetch(url, {
      headers: { "Content-Type": "application/json" },
      ...opts,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.detail || `Request failed (${res.status})`);
    return data;
  }

  function saveSession(code, token) {
    state.roomCode = code;
    state.playerToken = token;
    localStorage.setItem(`${STORAGE_ROOM_PREFIX}${code}`, token);
    const url = new URL(window.location.href);
    url.searchParams.set("room", code);
    window.history.replaceState({}, "", url.toString());
  }

  function getInviteUrl() {
    const url = new URL(window.location.origin);
    url.searchParams.set("room", state.roomCode);
    return url.toString();
  }

  async function copyInviteLink() {
    if (!state.roomCode) return;
    const link = getInviteUrl();
    try {
      await navigator.clipboard.writeText(link);
      showToast(`Invite link copied! Room ${state.roomCode}`);
    } catch {
      showToast(`Share code: ${state.roomCode}`);
    }
  }

  function startPollingFallback() {
    clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      if (!state.roomCode || state.wsOpen) return;
      try {
        const qs = state.playerToken ? `?token=${encodeURIComponent(state.playerToken)}` : "";
        const fresh = await api(`/api/rooms/${state.roomCode}${qs}`);
        state.game = fresh;
        render();
      } catch {}
    }, 1100);
  }

  function connectWs() {
    if (!state.roomCode) return;
    startPollingFallback();
    if (state.ws) {
      try { state.ws.close(); } catch {}
    }
    const wsHost = (window.J30_WS_HOST || "").trim() || window.location.host;
    const proto = (window.J30_WS_HOST || window.location.protocol === "https:") ? "wss:" : "ws:";
    const qs = state.playerToken ? `?token=${encodeURIComponent(state.playerToken)}` : "";
    const ws = new WebSocket(`${proto}//${wsHost}/ws/${state.roomCode}${qs}`);
    state.ws = ws;
    state.wsOpen = false;

    ws.onopen = () => {
      state.wsOpen = true;
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === "state") {
          state.hint = null;
          state.game = msg.data;
          render();
        } else if (msg.type === "error") {
          showToast(msg.message || "Action error");
        }
      } catch {}
    };

    ws.onclose = () => {
      state.wsOpen = false;
      if (state.roomCode) {
        clearTimeout(state.reconnectTimer);
        state.reconnectTimer = setTimeout(connectWs, 1800);
      }
    };
  }

  function buildCardHtml(card, opts = {}) {
    const { trumpSuit = -1, playable = false, dimmed = false, winnerGlow = false, hintPick = false } = opts;
    const isTrump = card.suit === trumpSuit;
    const classes = [
      "playing-card",
      card.color === "red" ? "red" : "",
      isTrump ? "trump-card" : "",
      playable ? "playable" : "",
      dimmed ? "dimmed" : "",
      winnerGlow ? "winner-glow" : "",
      hintPick ? "hint-pick" : "",
    ].filter(Boolean).join(" ");

    return `
      <div class="${classes}" data-card-id="${card.id}">
        <div class="card-corner">
          <span class="card-rank">${card.rank}</span>
          <span class="card-suit-sm">${card.suit_symbol}</span>
        </div>
        ${isTrump ? '<span class="card-trump-tag">T</span>' : ""}
        <div class="card-center-suit">${card.suit_symbol}</div>
      </div>
    `;
  }

  function render() {
    const g = state.game;
    if (!g) {
      showView("landing");
      return;
    }
    if (g.status === "lobby") {
      showView("lobby");
      renderLobby(g);
    } else {
      showView("game");
      renderGame(g);
    }
  }

  function renderLobby(g) {
    $("lobby-code").textContent = g.room_code;
    const seatsEl = $("lobby-seats");
    seatsEl.innerHTML = "";

    g.seats.forEach((s) => {
      const row = document.createElement("div");
      row.className = "seat-row";

      const badge = s.kind === "bot"
        ? `AI · ${s.bot_tier.toUpperCase()}`
        : (s.occupied ? (s.is_you ? "You (Host)" : "Human Joined") : "Waiting for friend...");

      let controlsHtml = "";
      if (g.is_host && !s.is_you) {
        const curVal = s.kind === "human" ? "human" : `bot:${s.bot_tier}`;
        controlsHtml = `
          <div class="seat-controls">
            <select data-seat="${s.seat}" class="seat-select">
              <option value="human" ${curVal === "human" ? "selected" : ""}>Human Friend</option>
              <option value="bot:champion" ${curVal === "bot:champion" ? "selected" : ""}>Champion AI</option>
              <option value="bot:strong" ${curVal === "bot:strong" ? "selected" : ""}>Strong AI</option>
              <option value="bot:casual" ${curVal === "bot:casual" ? "selected" : ""}>Casual AI</option>
            </select>
          </div>
        `;
      } else {
        controlsHtml = `<span class="bid-chip">${s.kind === "bot" ? "🤖 Bot" : (s.occupied ? "✓ Ready" : "Open")}</span>`;
      }

      row.innerHTML = `
        <div class="seat-meta">
          <div class="seat-name">${s.name}</div>
          <div class="seat-sub">${badge}</div>
        </div>
        ${controlsHtml}
      `;
      seatsEl.appendChild(row);
    });

    seatsEl.querySelectorAll(".seat-select").forEach((sel) => {
      sel.addEventListener("change", async (e) => {
        const seat = Number(e.target.dataset.seat);
        const val = e.target.value;
        const kind = val === "human" ? "human" : "bot";
        const bot_tier = val.startsWith("bot:") ? val.split(":")[1] : "champion";
        try {
          await api(`/api/rooms/${g.room_code}/seat`, {
            method: "POST",
            body: JSON.stringify({ player_token: state.playerToken, seat, kind, bot_tier }),
          });
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    const hostOpts = $("lobby-host-options");
    hostOpts.classList.toggle("hidden", !g.is_host);
    const hintToggle = $("toggle-allow-hints");
    hintToggle.checked = Boolean(g.allow_hints);

    const startBtn = $("btn-start-match");
    startBtn.disabled = !g.all_seats_ready;
    $("lobby-wait-msg").textContent = g.all_seats_ready
      ? "All 3 seats filled. Ready to deal Round 1!"
      : "Share the invite link or switch open seats to Champion AI to start.";
  }

  function renderGame(g) {
    const r = g.round;
    if (!r) return;

    const mySeat = g.viewer_seat !== null ? g.viewer_seat : 0;
    const leftSeat = (mySeat + 1) % 3;
    const rightSeat = (mySeat + 2) % 3;

    // HUD
    $("hud-round").textContent = `R${r.round_num} / ${r.total_rounds}`;
    const trumpEl = $("hud-trump");
    trumpEl.textContent = `${r.trump_symbol} ${r.trump_name}`;
    trumpEl.className = `hud-pill trump-pill ${r.trump_color === "red" ? "is-red" : "is-black"}`;
    $("hud-room-copy").textContent = `Room ${g.room_code}`;

    const isMyTurn = g.status === "playing" && r.current_player === g.viewer_seat;
    const hintBtn = $("btn-hint");
    hintBtn.style.display = g.allow_hints && isMyTurn ? "inline-block" : "none";

    // Render Opponent Pods
    renderPod($("opp-left"), g, r, leftSeat);
    renderPod($("opp-right"), g, r, rightSeat);

    // Turn Banner
    const tb = $("turn-banner");
    if (r.trick_winner_banner !== null && r.trick_winner_banner !== undefined) {
      const wName = g.seats[r.trick_winner_banner].name;
      tb.textContent = `${wName} takes the trick`;
      tb.className = "turn-banner";
    } else if (r.phase === "bidding") {
      if (isMyTurn) {
        tb.textContent = `Your turn to bid (${r.cards_dealt} card${r.cards_dealt > 1 ? "s" : ""})`;
        tb.className = "turn-banner your-turn";
      } else if (r.current_player !== null) {
        tb.textContent = `${g.seats[r.current_player].name} is bidding...`;
        tb.className = "turn-banner";
      }
    } else if (r.phase === "playing") {
      if (isMyTurn) {
        tb.textContent = `Your turn · Trick ${r.trick_num}/${r.cards_dealt}`;
        tb.className = "turn-banner your-turn";
      } else if (r.current_player !== null) {
        tb.textContent = `${g.seats[r.current_player].name} to play...`;
        tb.className = "turn-banner";
      }
    }

    // Center Trick Slots
    const slotMap = {
      [leftSeat]: $("trick-slot-left"),
      [rightSeat]: $("trick-slot-right"),
      [mySeat]: $("trick-slot-self"),
    };
    Object.values(slotMap).forEach((el) => { el.innerHTML = ""; });
    (r.current_trick || []).forEach((play) => {
      const slot = slotMap[play.seat];
      if (!slot) return;
      const isWin = r.trick_winner_banner === play.seat;
      slot.innerHTML = buildCardHtml(play.card, { trumpSuit: r.trump, winnerGlow: isWin });
    });

    // Hint Banner
    const hb = $("hint-banner");
    if (state.hint && isMyTurn) {
      if (state.hint.phase === "bidding") {
        hb.textContent = `AI Coach recommends bidding ${state.hint.recommended_bid}`;
      } else if (state.hint.recommended_card) {
        const c = state.hint.recommended_card;
        hb.textContent = `AI Coach recommends playing ${c.rank}${c.suit_symbol}`;
      }
      hb.classList.remove("hidden");
    } else {
      hb.classList.add("hidden");
    }

    // Bidding Tray
    const bidTray = $("bid-tray");
    if (g.status === "playing" && r.phase === "bidding" && isMyTurn) {
      bidTray.classList.remove("hidden");
      const hookNote = $("bid-hook-note");
      hookNote.textContent = r.forbidden_bid !== null && r.forbidden_bid !== undefined
        ? `Hook: ${r.forbidden_bid} locked (sum ≠ ${r.cards_dealt})`
        : "Pick exact tricks";

      const btns = $("bid-buttons");
      btns.innerHTML = "";
      const legalSet = new Set(r.legal_bids || []);
      for (let b = 0; b <= r.cards_dealt; b++) {
        const btn = document.createElement("button");
        const isForbidden = !legalSet.has(b);
        const isRec = state.hint && state.hint.phase === "bidding" && state.hint.recommended_bid === b;
        btn.className = `bid-btn ${isForbidden ? "forbidden" : ""} ${isRec ? "recommended" : ""}`;
        btn.textContent = String(b);
        btn.disabled = isForbidden;
        if (!isForbidden) {
          btn.addEventListener("click", () => submitBid(b));
        }
        btns.appendChild(btn);
      }
    } else {
      bidTray.classList.add("hidden");
    }

    // Self Bar
    const selfSeat = g.seats[mySeat];
    const selfBid = r.bids[mySeat];
    const selfWon = r.tricks_won[mySeat];
    const selfChipClass = selfBid === null ? "" : (selfWon === selfBid ? "hit" : (selfWon > selfBid ? "bust" : ""));
    const selfBar = $("self-bar");
    selfBar.className = `self-bar ${isMyTurn ? "active-turn" : ""}`;
    selfBar.innerHTML = `
      <div>
        <strong>${selfSeat.name}</strong>
        ${r.first_player === mySeat ? '<span class="pill-live" style="margin-left:6px;">1st</span>' : ""}
      </div>
      <div style="display:flex;gap:8px;align-items:center;">
        <span class="bid-chip ${selfChipClass}">Won ${selfWon} / Bid ${selfBid === null ? "–" : selfBid}</span>
        <span class="pod-score">${g.scores[mySeat]} pts</span>
      </div>
    `;

    // Hand Cards
    const handEl = $("hand-tray");
    handEl.innerHTML = "";
    const legalCards = new Set(r.legal_cards || []);
    const canPlayCard = g.status === "playing" && r.phase === "playing" && isMyTurn;
    const hintCardId = state.hint && state.hint.recommended_card ? state.hint.recommended_card.id : -1;

    (r.your_hand || []).forEach((card) => {
      const wrap = document.createElement("div");
      wrap.className = "hand-card-wrap";
      const isPlayable = canPlayCard && legalCards.has(card.id);
      const isDimmed = canPlayCard && !legalCards.has(card.id);
      wrap.innerHTML = buildCardHtml(card, {
        trumpSuit: r.trump,
        playable: isPlayable,
        dimmed: isDimmed,
        hintPick: isPlayable && card.id === hintCardId,
      });
      if (isPlayable) {
        wrap.firstElementChild.addEventListener("click", () => submitCard(card.id));
      }
      handEl.appendChild(wrap);
    });

    // Round Summary / Match Over Overlay
    const overlay = $("round-overlay");
    if (g.status === "round_summary" || g.status === "match_over") {
      overlay.classList.remove("hidden");
      const summary = r.last_round_summary;
      const isOver = g.status === "match_over";
      $("overlay-eyebrow").textContent = isOver ? "Match Complete · 10 Rounds" : `Round ${summary.round_num} of 10 Complete`;

      if (isOver) {
        const winnerNames = g.winners.map((w) => g.seats[w].name).join(" & ");
        $("overlay-title").textContent = `🏆 ${winnerNames} Win${g.winners.length === 1 ? "s" : ""}!`;
      } else {
        $("overlay-title").textContent = `Round ${summary.round_num} (${summary.trump_symbol} ${summary.trump_name})`;
      }

      const rowsEl = $("overlay-rows");
      rowsEl.innerHTML = "";
      const order = [0, 1, 2].sort((a, b) => g.scores[b] - g.scores[a]);
      order.forEach((seatIdx) => {
        const s = g.seats[seatIdx];
        const bid = summary.bids[seatIdx];
        const won = summary.tricks[seatIdx];
        const delta = summary.deltas[seatIdx];
        const row = document.createElement("div");
        const isWin = isOver && g.winners.includes(seatIdx);
        row.className = `summary-row ${isWin ? "winner-row" : ""}`;
        row.innerHTML = `
          <div>
            <strong>${isWin ? "🏆 " : ""}${s.name}</strong>
            <div style="font-size:12px;color:var(--muted);">Bid ${bid} · Won ${won}</div>
          </div>
          <div style="text-align:right;">
            <div class="${delta >= 0 ? "delta-pos" : "delta-neg"}">${delta >= 0 ? "+" : ""}${delta}</div>
            <div style="font-size:12px;color:var(--gold);font-weight:700;">Total ${g.scores[seatIdx]}</div>
          </div>
        `;
        rowsEl.appendChild(row);
      });

      $("btn-next-round").classList.toggle("hidden", isOver);
      $("btn-play-again").classList.toggle("hidden", !isOver);
    } else {
      overlay.classList.add("hidden");
    }
  }

  function renderPod(el, g, r, seatIdx) {
    const s = g.seats[seatIdx];
    const bid = r.bids[seatIdx];
    const won = r.tricks_won[seatIdx];
    const isTurn = g.status === "playing" && r.current_player === seatIdx;
    const chipClass = bid === null ? "" : (won === bid ? "hit" : (won > bid ? "bust" : ""));

    el.className = `player-pod ${isTurn ? "active-turn" : ""}`;
    el.innerHTML = `
      <div class="pod-top">
        <div class="pod-name">
          ${s.is_thinking ? '<span class="thinking-dot"></span>' : ""}
          ${s.kind === "bot" ? "🤖 " : ""}${s.name}
          ${r.first_player === seatIdx ? " ★" : ""}
        </div>
        <div class="pod-score">${g.scores[seatIdx]}</div>
      </div>
      <div class="pod-bottom">
        <span class="bid-chip ${chipClass}">Won ${won} / Bid ${bid === null ? "–" : bid}</span>
        <span>${r.hand_counts[seatIdx]} cards</span>
      </div>
    `;
  }

  async function submitBid(bid) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ action: "bid", bid }));
      return;
    }
    try {
      await api(`/api/rooms/${state.roomCode}/bid`, {
        method: "POST",
        body: JSON.stringify({ player_token: state.playerToken, bid }),
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  async function submitCard(cardId) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify({ action: "play", card_id: cardId }));
      return;
    }
    try {
      await api(`/api/rooms/${state.roomCode}/play`, {
        method: "POST",
        body: JSON.stringify({ player_token: state.playerToken, card_id: cardId }),
      });
    } catch (err) {
      showToast(err.message);
    }
  }

  function renderScoreboardModal() {
    const g = state.game;
    const body = $("scoreboard-content");
    if (!g) {
      body.textContent = "Start a match to see the 10-round scoreboard.";
      return;
    }
    const headers = g.seats.map((s) => `<th>${s.name}</th>`).join("");
    let rows = "";
    (g.history || []).forEach((h) => {
      const cells = [0, 1, 2].map((i) => {
        const d = h.deltas[i];
        return `<td>${h.tricks[i]}/${h.bids[i]} <span class="${d >= 0 ? "delta-pos" : "delta-neg"}">(${d >= 0 ? "+" : ""}${d})</span></td>`;
      }).join("");
      rows += `<tr><td>R${h.round_num} ${h.trump_symbol}</td>${cells}</tr>`;
    });
    const totals = g.scores.map((sc) => `<td style="color:var(--gold);font-weight:800;">${sc}</td>`).join("");
    body.innerHTML = `
      <table class="ledger">
        <thead><tr><th>Rd</th>${headers}</tr></thead>
        <tbody>
          ${rows || '<tr><td colspan="4" style="color:var(--muted);">No completed rounds yet.</td></tr>'}
          <tr><td><strong>Total</strong></td>${totals}</tr>
        </tbody>
      </table>
    `;
  }

  async function openLabModal() {
    $("modal-lab").classList.remove("hidden");
    const body = $("lab-content");
    body.innerHTML = "Loading live autoresearch metrics...";
    try {
      const [status, expData, nash] = await Promise.all([
        api("/api/research/status"),
        api("/api/research/experiments?limit=25"),
        api("/api/research/r1-nash"),
      ]);

      const exps = expData.experiments || [];
      const keptElos = [];
      let curElo = 0;
      exps.forEach((e) => {
        if (e.decision === "KEEP" && e.league && typeof e.league.elo_over_heuristic === "number") {
          curElo = e.league.elo_over_heuristic;
        }
        keptElos.push({ id: e.exp_id, elo: curElo, kept: e.decision === "KEEP" });
      });

      const chartSvg = buildEloChartSvg(keptElos);
      const expRows = [...exps].reverse().slice(0, 14).map((e) => {
        const m = e.confirm || e.screen || {};
        const wr = ((m.combined_win_rate ?? m.win_rate_1v2 ?? 0.333) * 100).toFixed(1);
        const diff = (m.combined_score_diff ?? m.score_diff_1v2 ?? 0).toFixed(2);
        return `
          <div class="exp-row">
            <div>
              <span class="${e.decision === "KEEP" ? "badge-keep" : "badge-discard"}">${e.decision}</span>
              <strong>#${e.exp_id}</strong> ${e.hypothesis || e.tag}
            </div>
            <div style="white-space:nowrap;color:var(--muted);">${wr}% (${Number(diff) >= 0 ? "+" : ""}${diff})</div>
          </div>
        `;
      }).join("");

      const r1Bid1Seat0 = nash.cards.filter((c) => c.seat0_p1 >= 0.5).map((c) => `${c.rank}${c.suit_symbol}`).join(" ");
      const r1Bid1Seat1After0 = nash.cards.filter((c) => c.seat1_after0_p1 >= 0.5).map((c) => `${c.rank}${c.suit_symbol}`).join(" ");
      const r1Bid1Seat1After1 = nash.cards.filter((c) => c.seat1_after1_p1 >= 0.5).map((c) => `${c.rank}${c.suit_symbol}`).join(" ");

      body.innerHTML = `
        <div class="lab-grid">
          <div class="lab-stat">
            <div class="lab-stat-k">Champion Generation</div>
            <div class="lab-stat-v">Gen ${status.generation ?? 0} ${status.running ? "⚡" : ""}</div>
          </div>
          <div class="lab-stat">
            <div class="lab-stat-k">Elo vs Heuristic Baseline</div>
            <div class="lab-stat-v">+${status.elo_over_heuristic ?? 0}</div>
          </div>
          <div class="lab-stat">
            <div class="lab-stat-k">Held-Out Win Rate (Parity 33%)</div>
            <div class="lab-stat-v">${((status.heldout_vs_heuristic_wr ?? 0.333) * 100).toFixed(1)}%</div>
          </div>
          <div class="lab-stat">
            <div class="lab-stat-k">Experiments (Kept / Total)</div>
            <div class="lab-stat-v">${status.kept_experiments ?? 0} / ${status.total_experiments ?? 0}</div>
          </div>
        </div>
        ${chartSvg}
        <h4 style="margin:14px 0 6px;color:var(--gold);">Solved Round-1 Nash Strategy (Trump ♠)</h4>
        <div style="font-size:12px;color:var(--muted);line-height:1.55;margin-bottom:12px;">
          <div><b>1st to bid -> Call 1 with:</b> ${r1Bid1Seat0}</div>
          <div><b>2nd after 0 -> Call 1 with:</b> ${r1Bid1Seat1After0}</div>
          <div><b>2nd after 1 -> Call 1 with:</b> ${r1Bid1Seat1After1}</div>
        </div>
        <h4 style="margin:12px 0 6px;color:var(--gold);">Recent Autoresearch Log</h4>
        <div>${expRows || "No experiments yet."}</div>
      `;
    } catch (err) {
      body.textContent = `Failed to load AI lab: ${err.message}`;
    }
  }

  function buildEloChartSvg(points) {
    if (points.length < 2) return "";
    const w = 600, h = 110, pad = 16;
    const maxElo = Math.max(100, ...points.map((p) => p.elo));
    const minElo = Math.min(0, ...points.map((p) => p.elo));
    const span = Math.max(1, maxElo - minElo);
    const coords = points.map((p, idx) => {
      const x = pad + (idx / (points.length - 1)) * (w - 2 * pad);
      const y = h - pad - ((p.elo - minElo) / span) * (h - 2 * pad);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    }).join(" ");
    return `
      <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:110px;background:rgba(0,0,0,0.22);border-radius:12px;">
        <polyline fill="none" stroke="#e6bf64" stroke-width="2.5" points="${coords}" />
      </svg>
    `;
  }

  // ==================== EVENT WIRING ====================
  function initLanding() {
    const savedName = localStorage.getItem(STORAGE_NAME_KEY) || "";
    $("input-name").value = savedName;

    document.querySelectorAll(".mode-card").forEach((btn) => {
      btn.addEventListener("click", async () => {
        const mode = btn.dataset.mode;
        const name = $("input-name").value.trim() || "Player 1";
        localStorage.setItem(STORAGE_NAME_KEY, name);
        try {
          const data = await api("/api/rooms", {
            method: "POST",
            body: JSON.stringify({
              player_name: name,
              mode,
              bot_tier: "champion",
              auto_start: mode === "solo",
            }),
          });
          saveSession(data.room_code, data.player_token);
          state.game = data.state;
          render();
          connectWs();
        } catch (err) {
          showToast(err.message);
        }
      });
    });

    $("btn-join-room").addEventListener("click", () => {
      const code = $("input-room-code").value.trim().toUpperCase();
      if (!code) return showToast("Enter a room code");
      joinByCode(code);
    });

    $("btn-copy-link").addEventListener("click", copyInviteLink);
    $("hud-room-copy").addEventListener("click", copyInviteLink);

    $("btn-leave-lobby").addEventListener("click", leaveRoom);
    $("btn-exit-game").addEventListener("click", leaveRoom);

    function leaveRoom() {
      state.roomCode = null;
      state.game = null;
      state.wsOpen = false;
      clearInterval(state.pollTimer);
      clearTimeout(state.reconnectTimer);
      if (state.ws) { try { state.ws.close(); } catch {} }
      window.history.replaceState({}, "", "/");
      showView("landing");
    }

    $("toggle-allow-hints").addEventListener("change", async (e) => {
      if (!state.game) return;
      try {
        await api(`/api/rooms/${state.roomCode}/seat`, {
          method: "POST",
          body: JSON.stringify({
            player_token: state.playerToken,
            seat: 0,
            kind: "human",
            allow_hints: e.target.checked,
          }),
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-start-match").addEventListener("click", async () => {
      try {
        await api(`/api/rooms/${state.roomCode}/start`, {
          method: "POST",
          body: JSON.stringify({ player_token: state.playerToken }),
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-next-round").addEventListener("click", async () => {
      try {
        await api(`/api/rooms/${state.roomCode}/next-round`, {
          method: "POST",
          body: JSON.stringify({ player_token: state.playerToken }),
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-play-again").addEventListener("click", async () => {
      try {
        await api(`/api/rooms/${state.roomCode}/start`, {
          method: "POST",
          body: JSON.stringify({ player_token: state.playerToken }),
        });
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-hint").addEventListener("click", async () => {
      try {
        showToast("Champion AI analyzing...");
        state.hint = await api(`/api/rooms/${state.roomCode}/hint`, {
          method: "POST",
          body: JSON.stringify({ player_token: state.playerToken }),
        });
        render();
      } catch (err) {
        showToast(err.message);
      }
    });

    $("btn-scoreboard").addEventListener("click", () => {
      renderScoreboardModal();
      $("modal-scoreboard").classList.remove("hidden");
    });
    $("btn-overlay-scoreboard").addEventListener("click", () => {
      renderScoreboardModal();
      $("modal-scoreboard").classList.remove("hidden");
    });
    $("btn-lab-game").addEventListener("click", openLabModal);
    $("btn-open-lab-landing").addEventListener("click", openLabModal);
    $("btn-open-rules").addEventListener("click", () => $("modal-rules").classList.remove("hidden"));

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", () => $(btn.dataset.close).classList.add("hidden"));
    });
    document.querySelectorAll(".modal").forEach((m) => {
      m.addEventListener("click", (e) => {
        if (e.target === m) m.classList.add("hidden");
      });
    });

    // Fetch live champion badge
    api("/api/research/status").then((st) => {
      const el = $("landing-champ-pill");
      if (st && st.generation !== undefined) {
        el.textContent = `Champion Gen ${st.generation} · +${Math.round(st.elo_over_heuristic || 0)} Elo`;
      }
    }).catch(() => {});

    // Auto-join if ?room=XXXX is in the URL
    const params = new URLSearchParams(window.location.search);
    const urlRoom = params.get("room");
    if (urlRoom) {
      $("input-room-code").value = urlRoom.toUpperCase();
      joinByCode(urlRoom.toUpperCase());
    }
  }

  async function joinByCode(code) {
    const savedToken = localStorage.getItem(`${STORAGE_ROOM_PREFIX}${code}`);
    const name = $("input-name").value.trim() || localStorage.getItem(STORAGE_NAME_KEY) || "";
    try {
      const data = await api(`/api/rooms/${code}/join`, {
        method: "POST",
        body: JSON.stringify({ player_name: name, player_token: savedToken }),
      });
      saveSession(data.room_code, data.player_token);
      state.game = data.state;
      render();
      connectWs();
    } catch (err) {
      showToast(err.message);
    }
  }

  initLanding();
})();
