// Bundled as text after the unmodified reference module. No dynamic imports,
// parent window, app state, network, external assets or storage are needed.
async function startSimulator(run, version, expectedHash) {
  const app = document.getElementById("app");
  function element(tag, text, className) {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function unavailable() {
    const error = element("p", "This copy could not be verified. Open an unchanged export in a current browser.");
    error.setAttribute("role", "alert");
    app.replaceChildren(error);
  }
  try {
    const text = document.getElementById("packet").textContent;
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    if (btoa(String.fromCharCode(...new Uint8Array(bytes))) !== expectedHash) return unavailable();
    const packet = JSON.parse(text);
    if (packet.version !== 1 || packet.engine !== version ||
        (packet.comparison === "matched") !== !!packet.before) return unavailable();
    const original = packet.current;
    const routed = "arms" in original;
    const observed = Array.isArray(original.cases);
    const saved = run(original);
    const before = packet.before && run(packet.before);
    const number = (x) => x.toLocaleString("en-CA");
    const poolName = (id) => packet.poolNames[id] || "Pool " + id.slice(1);
    const currency = original.currency;
    function money(cents) {
      if (cents == null) return "Unknown";
      const value = BigInt(cents);
      const magnitude = value < 0n ? -value : value;
      return (value < 0n ? "−" : "") + currency + " " + number(magnitude / 100n) +
        "." + String(magnitude % 100n).padStart(2, "0");
    }
    const seconds = (ticks) => {
      const tail = String(ticks % 10000n).padStart(4, "0").replace(/0+$/, "");
      return number(ticks / 10000n) + (tail ? "." + tail : "") + " s";
    };
    function served(result) {
      if (!result.feasible) return "Unknown";
      if (!routed || result.ledger.completedKnown) return number(result.feasible.units);
      const range = result.ledger.completedBounds;
      return number(range.min) + "–" + number(range.max);
    }
    const ratio = (result) => served(result) + " / " + number(result.requested.units);
    const contribution = (result) => routed ? result.ledger.contributionCents : result.feasible?.profitCents;
    const line = (name, value, id) => {
      const row = element("div", null, "row");
      const valueField = element("strong", value);
      if (id) valueField.id = id;
      row.append(element("span", name), valueField);
      return row;
    };
    const frame = element("header");
    frame.append(element("strong", "AXIOM", "brand"), element("span", "Offline simulator", "badge"));
    const title = element("div", null, "title");
    const intro = element("div");
    intro.append(element("p", (routed ? "Routed" : "Serial") + "  /  One week", "kicker"),
      element("h1", "How much work gets through?"));
    const reset = element("button", "Reset inputs");
    reset.type = "button";
    reset.id = "reset";
    title.append(intro, reset);
    const hero = element("section", null, "hero");
    hero.setAttribute("aria-label", "Completed cases out of requested cases");
    function metric(name, id, value) {
      const cell = element("div");
      const count = element("strong", value);
      count.id = id;
      cell.append(element("span", name, "kicker"), count);
      hero.append(cell);
      return count;
    }
    const completed = metric("Live · served / requested", "served", "");
    completed.setAttribute("role", "status");
    completed.setAttribute("aria-atomic", "true");
    metric("As exported", "saved", ratio(saved));
    if (before) metric("Before", "before", ratio(before));
    const grid = element("div", null, "grid");
    const panel = element("section", null, "panel");
    panel.setAttribute("aria-label", "What-if inputs");
    const readouts = element("section", null, "panel output");
    readouts.setAttribute("aria-label", "Modeled results");
    grid.append(panel, readouts);
    const foot = element("footer");
    const note = packet.comparison === "matched"
      ? "Before is the paired parent. Both references remain fixed while you edit."
      : packet.comparison === "stale" ? "The parent changed. No before comparison is available."
        : "No comparable parent was included.";
    const info = element("details");
    const comparison = element("p", note);
    comparison.id = "comparison";
    comparison.dataset.comparison = packet.comparison;
    info.append(element("summary", "Model assumptions"),
      line("Price per completion", money(original.unitPriceCents)), line("Fixed cost", money(original.fixedWeeklyCents)),
      line("Variable cost per completion", original.variableCentsPerUnit === undefined
        ? "Excluded" : money(original.variableCentsPerUnit)));
    const resources = routed ? original.pools : original.resources;
    if (routed) {
      for (const p of resources) info.append(line(poolName(p.id) + " hourly rate", money(p.rateCentsPerHour)));
    } else {
      original.steps.forEach((s, i) => {
        const rework = s.reworkBps == null ? "Unknown" : number(s.reworkBps / 100) + "%";
        info.append(element("h3", "Step " + (i + 1)), line("Hourly rate", money(s.rateCentsPerHour)),
          line("Repeat rate", rework), line("Setup per batch", s.setupSeconds == null ? "Unknown" : number(s.setupSeconds) + " s"),
          line("Batch size", number(s.batchSize)), line("Per unit", money(s.unitCents)),
          line("Per repeat", money(s.repeatCents)), line("Per setup", money(s.setupCents)));
      });
    }
    foot.append(info, element("p", "A model, not a forecast. Released time is not cash saved. Changes stay on this page; reopen to reset."),
      element("p", version + " · Offline copy 1", "version"));
    const basis = element("p", (packet.synthetic ? "Illustrative model. " : "") +
      (observed ? "Observed cases are anonymous. Their mix and order are fixed."
        : routed ? "Assumed mix. Change the split without changing the total." : "Test one week of demand against shared capacity."),
      "basis");
    app.replaceChildren(frame, title, basis, hero, comparison, grid, foot);

    let scenario, result;
    const inspect = element("section");
    inspect.id = "inspect-case";
    const ordinal = element("input");
    ordinal.id = "case-ordinal";
    const detail = element("div");
    if (routed && saved.trace.length) {
      const label = element("label", "Queue position (1-" + number(saved.trace.length) + ")", "control");
      Object.assign(ordinal, { type: "number", min: "1", max: String(saved.trace.length), step: "1", required: true });
      label.append(ordinal);
      detail.setAttribute("aria-live", "polite");
      inspect.append(element("h3", "Inspect a case"), label, detail);
      ordinal.addEventListener("input", showCase);
    }
    const sameMix = () => !routed || observed || scenario.cases.exception === original.cases.exception;
    function showCase() {
      const index = ordinal.valueAsNumber - 1;
      if (!Number.isSafeInteger(index) || !result.trace[index]) {
        ordinal.setAttribute("aria-invalid", "true");
        detail.replaceChildren(element("p", "Enter a listed queue position.", "warn"));
        return;
      }
      ordinal.removeAttribute("aria-invalid");
      const row = result.trace[index];
      const label = entry => entry.disposition === "capacity_unknown" ? "capacity unknown" : entry.disposition;
      detail.replaceChildren(line("#" + (index + 1) + " · " + row.classification, label(row), "case-disposition"));
      if (before && sameMix()) detail.append(line("Before · same position", label(before.trace[index]), "case-before"));
    }
    function render() {
      result = run(scenario);
      const aligned = before && sameMix() && scenario.requestedUnits === original.requestedUnits;
      comparison.textContent = before && !aligned
        ? "Live inputs change the cohort. Before applies only to the original export; no live comparison."
        : note;
      completed.textContent = ratio(result);
      const rows = [element("h2", "Weekly outcome")];
      const ledger = result.ledger;
      if (ledger) {
        const { cases } = result.requested;
        const mix = number(cases.standard) + " standard · " + number(cases.exception) + " exceptions" +
          (cases.missing ? " · " + number(cases.missing) + " missing" : "");
        rows.push(element("p", mix, "mix"), line("On hold", number(ledger.held), "held"),
          line("Deferred", number(ledger.deferred), "deferred"),
          line("Rejected", number(ledger.rejected), "rejected"),
          line("Unresolved capacity", number(ledger.capacityUnknown), "unresolved"));
        if (!ledger.completedKnown) rows.push(element("p", "Served is a range until capacity is known.", "warn"));
      } else {
        const gates = result.requested;
        const deferred = result.feasible && !gates.failedGates.length && !gates.unknownGates.length
          ? number(gates.units - result.feasible.units) : "Unknown";
        rows.push(line("Capacity deferrals", deferred, "deferred"), element("p", "Serial mode does not track individual holds."));
      }
      rows.push(line("Currency", currency, "currency"));
      if (ledger && ledger.arrived) {
        if (aligned && ledger.completedKnown && before.ledger.completedKnown) {
          let gained = 0, lost = 0;
          result.trace.forEach((row, i) => {
            const was = before.trace[i].disposition === "completed";
            const now = row.disposition === "completed";
            if (now && !was) gained++;
            if (was && !now) lost++;
          });
          rows.push(line("Completed vs. before", number(gained) + " gained, " + number(lost) + " lost", "completion-movement"));
          if (gained && lost) rows.push(element("p", "Different cases completed. Counts alone do not establish a winner.", "warn"));
        }
        showCase();
        rows.push(inspect);
      }
      rows.push(line("Revenue", money(ledger ? ledger.revenueCents : result.feasible?.revenueCents), "revenue"),
        line("Contribution", money(contribution(result)), "contribution"));
      if (contribution(result) == null) rows.push(element("p", "A price, cost or feasible count is unknown. No margin is assumed."));
      const policy = element("section", null, "policy");
      if (scenario.gates.length || scenario.missing) {
        policy.append(element("h3", "Fixed rules"));
        for (const gate of scenario.gates) {
          const hold = scenario.hold;
          const scope = hold?.gateId === gate.id ? (hold.placement === "after_exception"
            ? "After exception review" : "Before exception review") : "All releases";
          policy.append(line(scope + " · Gate " + gate.id.slice(1), gate.state));
        }
        if (scenario.missing) policy.append(line("Missing classification", scenario.missing.disposition));
        rows.push(policy);
      }
      rows.push(element("h3", "Capacity pressure"), element("p", "Time requested / time available, before gate decisions."));
      for (const pool of result.requested.pools) {
        const raw = routed ? BigInt(pool.demandSeconds) * 10000n : BigInt(pool.usedTicks ?? pool.minimumTicks);
        const unknown = !routed && pool.usedTicks == null;
        const amount = unknown ? (raw === 0n ? "Unknown" : "≥ " + seconds(raw)) : seconds(raw);
        const max = pool.availableSeconds;
        const cap = max == null ? "Unknown" : number(max) + " s";
        const load = element("div", null, "load " + pool.state);
        const name = pool.state === "blocked" ? "Over capacity" : (unknown || max == null) ? "Unknown"
          : raw === 0n ? "No demand" : raw === BigInt(max) * 10000n ? "At capacity" : "Fits";
        load.append(line(poolName(pool.id) + " · " + name, amount + " / " + cap, "load-" + pool.id));
        if (!unknown && max != null && max > 0) {
          const bar = element("progress");
          bar.max = max * 10000;
          bar.value = raw >= BigInt(bar.max) ? bar.max : Number(raw);
          bar.setAttribute("aria-hidden", "true");
          load.append(bar);
        }
        rows.push(load);
      }
      readouts.replaceChildren(...rows);
    }
    function control(label, id, value, low, high, update) {
      if (value == null || high <= low) {
        panel.append(line(label, value == null ? "Unknown" : number(value)));
        return;
      }
      const field = element("div", null, "control");
      const text = element("label", label);
      const exact = element("input");
      exact.type = "number";
      exact.id = id;
      text.htmlFor = id;
      const slider = element("input");
      slider.type = "range";
      slider.id = id + "-range";
      slider.setAttribute("aria-label", label);
      for (const input of [exact, slider]) {
        input.min = String(low);
        input.step = "1";
        input.max = String(high);
      }
      let last;
      let extent = id === "exceptions" ? high : Math.min(high, Math.max(value * 2, low + 20));
      const set = (v) => {
        last = v;
        // Local, useful drag range. The exact field accepts the whole engine domain.
        extent = Math.max(extent, v);
        slider.max = String(extent);
        exact.value = slider.value = String(v);
        exact.removeAttribute("aria-invalid");
      };
      set(value);
      slider.addEventListener("input", () => {
        set(slider.valueAsNumber);
        update(last);
        render();
      });
      exact.addEventListener("input", () => {
        if (!exact.validity.valid || !Number.isSafeInteger(exact.valueAsNumber)) {
          exact.setAttribute("aria-invalid", "true");
          return;
        }
        set(exact.valueAsNumber);
        update(last);
        render();
      });
      exact.addEventListener("blur", () => set(last));
      field.append(text, exact, slider);
      panel.append(field);
    }
    function initialize() {
      scenario = JSON.parse(JSON.stringify(original));
      if (routed && saved.trace.length) {
        const first = saved.trace.findIndex(r => r.disposition !== "completed");
        ordinal.value = String(first < 0 ? 1 : first + 1);
      }
      panel.replaceChildren(element("h2", "What if?"));
      if (routed) {
        const orders = { observed: "Observed order", standard_first: "Standard first",
          exception_first: "Exceptions first", interleaved: "Interleaved" };
        panel.append(element("p", number(scenario.requestedUnits) + " cases · " + orders[scenario.order]));
        if (!observed) {
          const total = scenario.cases.standard + scenario.cases.exception;
          control("Exception cases", "exceptions", scenario.cases.exception, 0, total, (n) => {
            scenario.cases.exception = n;
            scenario.cases.standard = total - n;
          });
        }
      } else {
        control("Weekly demand", "volume", scenario.requestedUnits, 0, 10000, (n) => { scenario.requestedUnits = n; });
      }
      panel.append(element("h3", "Available seconds"));
      for (const pool of routed ? scenario.pools : scenario.resources) {
        control(poolName(pool.id) + " capacity", "capacity-" + pool.id, pool.availableSeconds, 0, 1e9,
          (n) => { pool.availableSeconds = n; });
      }
      panel.append(element("h3", "Seconds per case"));
      const duration = (name, id, s, twin) => control(name + " · " + poolName(s.poolId), id,
        s.seconds, s.seconds === 0 ? 0 : 1, 86400, (n) => {
          s.seconds = n;
          if (twin) twin.seconds = n;
        });
      if (routed) {
        if (scenario.intake) duration("Intake", "intake", scenario.intake);
        for (const arm of ["standard", "exception"]) {
          const name = arm === "standard" ? "Standard" : "Exception";
          const steps = scenario.arms[arm];
          steps.slice(0, steps.length - packet.sharedTail)
            .forEach((s, i) => duration(name + " " + (i + 1), arm + "-" + (i + 1), s));
        }
        for (let i = 0; i < packet.sharedTail; i++) {
          const offset = i - packet.sharedTail;
          duration("Shared " + (i + 1), "shared-" + (i + 1),
            scenario.arms.standard.at(offset), scenario.arms.exception.at(offset));
        }
      } else {
        scenario.steps.forEach((s, i) => control("Step " + (i + 1) + " · " + poolName(s.resourceId),
          "step-" + (i + 1), s.activeSeconds, 0, 1e7, (n) => { s.activeSeconds = n; }));
      }
      panel.append(element("p", "Drag or enter a whole number. Invalid entries revert on blur."));
      render();
    }
    reset.addEventListener("click", initialize);
    initialize();
  } catch {
    unavailable();
  }
}
