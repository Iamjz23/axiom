// Runs after the complete, unmodified routedPlan.mjs reference module.
// Only the anonymous, capacity-limited local copy changes during a session.
async function startSimulator(run, version, expectedHash) {
  const root = document.getElementById("app");
  function el(tag, text, cls, id) {
    const node = document.createElement(tag);
    if (text != null) node.textContent = text;
    if (cls) node.className = cls;
    if (id) node.id = id;
    return node;
  }
  function unavailable() {
    const error = el("p", "This copy could not be verified. Open an unchanged export in a current browser.");
    error.setAttribute("role", "alert");
    root.replaceChildren(error);
  }
  try {
    const raw = document.getElementById("packet").textContent;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    if (btoa(String.fromCharCode(...new Uint8Array(digest))) !== expectedHash) return unavailable();
    const packet = JSON.parse(raw);
    const original = packet.current;
    if (packet.version !== 2 || packet.engine !== version || original.engineVersion !== version ||
        (packet.comparison === "matched") !== !!packet.before) return unavailable();
    const joint = version === VECTOR_ENGINE_VERSION;
    const saved = run(original);
    const before = packet.before && run(packet.before);
    const number = n => n.toLocaleString("en-CA");
    const pool = id => packet.poolNames[id];
    const seconds = n => n == null ? "Unknown" : number(n) + " s";
    const charge = n => n === "capacity_unknown" ? "capacity unknown" : n;
    function money(cents) {
      if (cents == null) return "Unknown";
      const n = BigInt(cents), a = n < 0n ? -n : n;
      return (n < 0n ? "-" : "") + original.currency + " " + number(a / 100n) +
        "." + String(a % 100n).padStart(2, "0");
    }
    function ratio(result) {
      const l = result.ledger, b = l.completedBounds;
      return (l.completedKnown ? number(l.completed) : number(b.min) + "-" + number(b.max)) +
        " / " + number(l.arrived);
    }
    function line(label, value, id) {
      const row = el("div", null, "row");
      row.append(el("span", label), el("strong", value, null, id));
      return row;
    }
    function button(text, id) {
      const item = el("button", text, null, id);
      item.type = "button";
      return item;
    }
    function details(text) {
      const box = el("details");
      box.append(el("summary", text));
      return box;
    }
    const frame = el("header");
    frame.append(el("strong", "AXIOM", "brand"), el("span", "Offline simulator", "badge"));
    const heading = el("div", null, "title"), intro = el("div");
    const reset = button("Reset inputs", "reset");
    intro.append(el("p", "Two decisions  /  One week", "kicker"),
      el("h1", joint ? "Can every partner take the case?" : "Who gets through both checks?"));
    heading.append(intro, reset);
    const basis = el("p", (packet.synthetic ? "Illustrative model. " : "") +
      (original.basis === "observed" ? "Ordered rows are anonymous." : "The joint mix is assumed.") +
      " Case order, classifications and approval rules stay fixed." +
      (joint ? " Each simultaneous step charges all partners or none. Any repeat follows its recorded scenario." : ""));
    const hero = el("section", null, "hero");
    function metric(label, id, text) {
      const card = el("div");
      const output = el("strong", text, null, id);
      card.append(el("span", label, "kicker"), output);
      hero.append(card);
      return output;
    }
    const served = metric("Live · served / requested", "served", ratio(saved));
    served.setAttribute("role", "status");
    served.setAttribute("aria-atomic", "true");
    metric("As exported", "saved", ratio(saved));
    if (before) metric("Before", "before", ratio(before));
    const comparison = el("p", before ? "Before is the matched parent. Both references remain fixed." :
      packet.comparison === "stale" ? "The parent changed. No before comparison is available."
        : "No comparable parent was included.", null, "comparison");
    comparison.dataset.comparison = packet.comparison;
    const grid = el("div", null, "grid");
    const inputs = el("section", null, "panel"), output = el("section", null, "panel output");
    inputs.setAttribute("aria-label", "What-if inputs");
    output.setAttribute("aria-label", "Modeled results");
    grid.append(inputs, output);

    const foot = el("footer");
    const assumptions = details("Rules and cost assumptions");
    assumptions.append(line("Price per completion", money(original.unitPriceCents)),
      line("Variable cost per completion", money(original.variableCentsPerUnit)),
      line("Fixed weekly cost", money(original.fixedWeeklyCents)));
    for (const p of original.pools) assumptions.append(line(pool(p.id) + " hourly rate", money(p.rateCentsPerHour)));
    for (const [i, d] of original.decisions.entries()) {
      assumptions.append(line("Check " + (i + 1) + " · missing classification",
        d.missing === "hold" ? "Hold" : "Exception route"));
    }
    for (const g of original.gates) {
      const i = original.decisions.findIndex(d => d.hold?.gateId === g.id);
      const scope = i === -1 ? "All releases" : "Check " + (i + 1) +
        (original.decisions[i].hold.placement === "before_exception" ? " · before exception" : " · after exception");
      assumptions.append(line(scope + (g.id === "delivery_window" ? " · delivery window" : "") +
        (g.reviewer ? " · " + g.reviewer : ""), g.state));
    }
    if (joint) assumptions.append(el("p", "A failed first verification can trigger one recorded retry. A failed or unknown second check holds the case. A blocked attempt cannot produce a verification result."));
    foot.append(assumptions,
      el("p", "This is a model, not a forecast. Resource seconds do not measure elapsed time. Unused time is not cash saved. Changes stay here; reopen to reset."),
      el("p", version + " · Offline copy 2", "version"));
    root.replaceChildren(frame, heading, basis, hero, comparison, grid, foot);

    const inspect = el("section", null, null, "inspect-case");
    inspect.append(el("h3", "Inspect a case"));
    const label = el("label", "Queue position (1–" + number(saved.ledger.arrived) + ")", "control");
    const ordinal = el("input", null, null, "case-ordinal");
    ordinal.type = "number";
    ordinal.min = "1";
    ordinal.max = String(saved.ledger.arrived);
    ordinal.step = "1";
    ordinal.required = true;
    const firstStop = saved.trace.find(r => r.disposition !== "completed");
    ordinal.value = String(firstStop?.ordinal ?? 1);
    label.append(ordinal);
    const detail = el("div", null, null, "case-debits");
    detail.setAttribute("aria-live", "polite");
    inspect.append(label, detail);

    let model, result, frameId = null;
    function showCase() {
      const i = ordinal.valueAsNumber - 1;
      if (!Number.isSafeInteger(i) || !result.trace[i]) {
        ordinal.setAttribute("aria-invalid", "true");
        detail.replaceChildren(el("p", "Enter a queue position in the listed range.", "warn"));
        return;
      }
      ordinal.removeAttribute("aria-invalid");
      const row = result.trace[i];
      const visits = row.visits ?? row.attempts.map(a => ({ attempt: 1, claims: [a] }));
      detail.replaceChildren(line("#" + row.ordinal + " · " + row.first + " / " + row.second,
        charge(row.disposition), "case-disposition"));
      if (before) detail.append(line("Before · same position", charge(before.trace[i].disposition), "case-before"));
      if (row.reason) detail.append(el("p", row.reason + (row.reviewer ? " " + row.reviewer : ""), "warn"));
      for (const v of visits) {
        for (const c of v.claims) {
          const text = line(pool(c.poolId) + " · " + (v.attempt === 2 ? "retry · " : "") +
            seconds(c.requiredSeconds) + " needed, " + seconds(c.remainingSeconds) + " remaining",
            seconds(c.chargedSeconds) + " · " + charge(c.status));
          Object.assign(text.dataset, { pool: c.poolId, attempt: v.attempt, required: c.requiredSeconds,
            remaining: c.remainingSeconds ?? "unknown", charged: c.chargedSeconds, status: c.status });
          detail.append(text);
        }
        if (v.outcome) detail.append(line("Verification " + v.attempt, v.outcome));
      }
      const sum = row.attempts.reduce((n, c) => n + c.chargedSeconds, 0);
      detail.append(line("Confirmed resource time", seconds(sum)));
    }
    ordinal.addEventListener("input", showCase);

    // Keep only one pending recalculation while dragging. The reference
    // engine supplies every charge, terminal, bound and amount.
    function schedule() {
      if (frameId != null) return;
      frameId = requestAnimationFrame(() => {
        frameId = null;
        try { render(run(model)); } catch { unavailable(); }
      });
    }
    function render(next) {
      result = next;
      served.textContent = ratio(next);
      const l = next.ledger;
      const rows = [el("h2", "Weekly outcome"), line("On hold", number(l.held), "held"),
        line("Deferred", number(l.deferred), "deferred"), line("Rejected", number(l.rejected), "rejected"),
        line("Unresolved capacity", number(l.capacityUnknown), "unresolved")];
      if (!l.completedKnown) rows.push(el("p", "Served is a range. Charges show confirmed use only.", "warn"));
      if (joint) rows.push(line("Retry attempts", number(l.retryAttempts), "retry-attempts"),
        line("Retry failed", number(l.retryExhausted), "retry-exhausted"),
        line("Retry unconfirmed", number(l.retryUnconfirmed), "retry-unconfirmed"));
      if (before) {
        if (l.completedKnown && before.ledger.completedKnown) {
          const delta = l.completed - before.ledger.completed;
          rows.push(line("Served vs. before", (delta > 0 ? "+" : "") + number(delta), "delta-completed"));
        }
        const changes = next.trace.filter((t, i) => before.trace[i].disposition !== t.disposition);
        rows.push(line("Changed dispositions", number(changes.length), "changed-count"));
        if (changes.length) {
          const changed = changes.slice(0, 4).map(t => "#" + t.ordinal + ": " +
            charge(before.trace[t.ordinal - 1].disposition) + " → " + charge(t.disposition));
          rows.push(el("p", changed.join(" · ") + (changes.length > 4 ? " · inspect more below" : ""), "mix"));
        }
      }
      rows.push(line("Currency", original.currency, "currency"));
      rows.push(line("Revenue", money(l.revenueCents), "revenue"), line("Labour", money(l.labourCents), "labour"),
        line("Contribution", money(l.contributionCents), "contribution"));
      if (l.contributionCents == null) rows.push(el("p", "A price, cost or feasible count is unknown. No margin is assumed."));
      if (l.arrived) { showCase(); rows.push(inspect); }
      rows.push(el("h3", "Weekly pressure"), el("p", "Full planned demand / weekly capacity, before stops."));
      for (const p of l.pools) {
        const load = el("div", null, "load " + p.state);
        load.append(line(pool(p.id), seconds(p.demandSeconds) + " / " + seconds(p.availableSeconds), "load-" + p.id),
          line("Confirmed use", seconds(p.usedSeconds), "used-" + p.id));
        if (p.availableSeconds > 0) {
          const bar = el("progress");
          bar.max = p.availableSeconds;
          bar.value = Math.min(bar.max, p.demandSeconds);
          bar.setAttribute("aria-hidden", "true");
          load.append(bar);
        }
        rows.push(load);
      }
      output.replaceChildren(...rows);
    }

    function control(title, id, value, low, high, apply) {
      if (value == null) {
        inputs.append(line(title, "Unknown"));
        return;
      }
      const row = el("div", null, "control");
      const name = el("label", title);
      const exact = el("input", null, null, id + "-exact"), slider = el("input", null, null, id);
      exact.type = "number";
      exact.required = true;
      slider.type = "range";
      slider.setAttribute("aria-label", title);
      name.htmlFor = exact.id;
      for (const input of [exact, slider]) {
        input.min = String(low);
        input.step = "1";
      }
      exact.max = String(high);
      let extent = Math.min(high, Math.max(value * 2, low + 20)), last = value;
      function set(n) {
        last = n;
        extent = Math.max(extent, n);
        slider.max = String(extent);
        slider.value = exact.value = String(n);
        exact.removeAttribute("aria-invalid");
      }
      set(value);
      for (const field of [slider, exact]) field.addEventListener("input", () => {
        const n = field.valueAsNumber;
        if (!field.validity.valid || !Number.isSafeInteger(n) || n < low || n > high) {
          exact.setAttribute("aria-invalid", "true");
          return;
        }
        set(n);
        apply(n);
        schedule();
      });
      exact.addEventListener("blur", () => set(last));
      row.append(name, exact, slider);
      inputs.append(row);
    }
    function initialize() {
      if (frameId != null) cancelAnimationFrame(frameId);
      frameId = null;
      model = structuredClone(original);
      inputs.replaceChildren(el("h2", "What if?"), el("p", "Change whole seconds. An invalid entry keeps the last valid value and resets on blur."),
        el("h3", "Weekly capacity"));
      for (const p of model.pools) control(pool(p.id) + " · seconds", "capacity-" + p.id,
        p.availableSeconds, 0, 1e9, n => { p.availableSeconds = n; });
      inputs.append(el("h3", "Seconds per attempt"));
      // Both arms can refer to a shared suffix. Offer one field per physical
      // operation and update every reference (including secondary claims).
      const work = new Map();
      function record(s, caption) {
        if (!work.has(s.id)) work.set(s.id, []);
        work.get(s.id).push({ step: s, caption });
      }
      model.prefix.forEach((s, i) => record(s, "Intake " + (i + 1)));
      model.decisions.forEach((d, i) => {
        for (const arm of ["standard", "exception"]) d.arms[arm].steps.forEach((s, j) =>
          record(s, "Check " + (i + 1) + " · " + arm + " " + (j + 1)));
      });
      let common = 0;
      for (const entries of work.values()) {
        const s = entries[0].step;
        const name = entries.length === 1 ? entries[0].caption : "Shared step " + (++common);
        control(name + " · " + pool(s.poolId), "step-" + s.id, s.seconds, 1, 86400,
          n => entries.forEach(e => { e.step.seconds = n; }));
        (s.extraResources ?? []).forEach((claim, i) => control(name + " · " + pool(claim.resourceId),
          "step-" + s.id + "-" + claim.resourceId, claim.activeSeconds, 1, 86400,
          n => entries.forEach(e => { e.step.extraResources[i].activeSeconds = n; })));
        if (s.retryEvents?.length) inputs.append(el("p",
          number(s.retryEvents.length) + " recorded repeat scenarios here. They apply only if the first check runs."));
      }
      ordinal.value = String(firstStop?.ordinal ?? 1);
      render(saved);
    }
    reset.addEventListener("click", initialize);
    initialize();
  } catch {
    unavailable();
  }
}
