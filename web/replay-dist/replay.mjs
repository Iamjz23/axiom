function V(e, n = "CAD") {
  if (e == null || e === "") return "unknown";
  const t = typeof e == "string" ? Number(e) : e;
  if (!Number.isFinite(t)) return "unknown";
  const i = (Math.abs(t) / 100).toLocaleString("en-CA", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2
  });
  return `${t < 0 ? "-" : ""}${n} ${i}`;
}
function B(e, n = 1) {
  if (e == null || e === "") return "unknown";
  const t = typeof e == "string" ? Number(e) : e;
  if (!Number.isFinite(t)) return "unknown";
  const o = t / 6e5;
  return Math.abs(o - Math.round(o)) < 1e-9 ? String(Math.round(o)) : o.toFixed(n);
}
function E(e) {
  return e === "blocked" ? "Blocked" : e === "unknown" ? "Unknown" : "Fits";
}
const Z = "serial-week/1", F = 10000n, C = 3600n * F, H = 1e4;
function w(e, n) {
  if (!e) throw new Error(n);
}
function $(e, n, t = Number.MAX_SAFE_INTEGER, o = !1) {
  o && e === null || w(Number.isSafeInteger(e) && e >= 0 && e <= t, "Invalid " + n);
}
function U(e, n) {
  w(Array.isArray(e) && e.length <= 40, "Invalid " + n);
  const t = /* @__PURE__ */ new Set();
  for (const o of e)
    w(
      o && typeof o.id == "string" && o.id.length > 0 && !t.has(o.id),
      "Missing or duplicate " + n + " id"
    ), t.add(o.id);
  return t;
}
function ee(e, n) {
  U(e, "nodes");
  const t = e.filter((s) => ["demand", "process", "economics"].includes(s.kind)), o = t.filter((s) => s.kind === "demand"), i = t.filter((s) => s.kind === "economics");
  w(o.length === 1 && i.length === 1, "Require one demand and one economics node");
  const a = new Map(t.map((s) => [s.id, s.kind])), d = /* @__PURE__ */ new Map(), r = /* @__PURE__ */ new Set();
  for (const s of n.filter((p) => p.relation === "flows_to"))
    w(
      ["demand", "process"].includes(a.get(s.source)) && ["process", "economics"].includes(a.get(s.target)) && s.sourceHandle === "volume_out" && s.targetHandle === "volume_in",
      "Incompatible flow edge " + s.source + " to " + s.target
    ), w(!d.has(s.source) && !r.has(s.target), "Split, merge or duplicate flow edge"), d.set(s.source, s.target), r.add(s.target);
  const f = /* @__PURE__ */ new Set(), c = [];
  let l = o[0].id;
  for (; l !== void 0; )
    w(!f.has(l), "Cycle at " + l), f.add(l), a.get(l) === "process" && c.push(l), l = d.get(l);
  return w(
    f.has(i[0].id) && f.size === t.length && c.length > 0,
    "Incomplete serial path or disconnected cycle"
  ), c;
}
function ne(e) {
  $(e.requestedUnits, "requestedUnits", H), w(["CAD", "USD"].includes(e.currency), "Select CAD or USD for this two-decimal model"), $(e.unitPriceCents, "unitPriceCents", void 0, !0), e.variableCentsPerUnit !== void 0 && $(e.variableCentsPerUnit, "variableCentsPerUnit", void 0, !0), $(e.fixedWeeklyCents, "fixedWeeklyCents", void 0, !0);
  const n = U(e.resources, "resources");
  for (const t of e.resources) $(t.availableSeconds, "availableSeconds", 1e9, !0);
  U(e.steps, "steps"), w(e.steps.length > 0, "Require at least one process step");
  for (const t of e.steps) {
    w(n.has(t.resourceId), "Unknown resource for " + t.id), $(t.batchSize, "batchSize", H), w(t.batchSize > 0, "batchSize must exceed zero");
    for (const o of ["activeSeconds", "setupSeconds"]) $(t[o], o, 1e7, !0);
    $(t.reworkBps, "reworkBps", 1e4, !0);
    for (const o of ["rateCentsPerHour", "unitCents", "repeatCents", "setupCents"])
      $(t[o], o, void 0, !0);
  }
  U(e.gates, "gates");
  for (const t of e.gates) w(["pass", "fail", "unknown"].includes(t.state), "Invalid gate");
}
function x(e, n) {
  const t = e < 0n ? -1n : 1n, o = e * t;
  return (t * ((2n * o + n) / (2n * n))).toString();
}
function te(e, n) {
  if (n === 0) return { ticks: 0n, timeKnown: !0, cost: 0n, costKnown: !0 };
  const t = BigInt(n), o = BigInt(Math.ceil(n / e.batchSize)), i = t * BigInt(e.reworkBps ?? 0), a = BigInt(e.activeSeconds ?? 0), d = o * BigInt(e.setupSeconds ?? 0) * F + a * (t * F + i), r = e.setupSeconds !== null && e.activeSeconds !== null && (e.activeSeconds === 0 || e.reworkBps !== null), f = e.repeatCents === 0 || e.reworkBps === 0 || e.repeatCents !== null && e.reworkBps !== null, l = (e.rateCentsPerHour === 0 || r && d === 0n || r && e.rateCentsPerHour !== null) && f && e.unitCents !== null && e.setupCents !== null, s = d * BigInt(e.rateCentsPerHour ?? 0) + (t * BigInt(e.unitCents ?? 0) + o * BigInt(e.setupCents ?? 0)) * C + i * BigInt(e.repeatCents ?? 0) * 3600n;
  return { ticks: d, timeKnown: r, cost: s, costKnown: l };
}
function M(e, n) {
  const t = new Map(e.resources.map((s) => [s.id, { ticks: 0n, timeKnown: !0 }]));
  let o = BigInt(e.fixedWeeklyCents ?? 0) * C, i = e.fixedWeeklyCents !== null;
  e.variableCentsPerUnit === null ? i = !1 : typeof e.variableCentsPerUnit == "number" && (o += BigInt(e.variableCentsPerUnit) * BigInt(n) * C);
  for (const s of e.steps) {
    const p = te(s, n), g = t.get(s.resourceId);
    g.ticks += p.ticks, g.timeKnown &&= p.timeKnown, o += p.cost, i &&= p.costKnown;
  }
  const a = e.resources.map((s) => {
    const p = t.get(s.id), g = s.availableSeconds !== null && p.ticks > BigInt(s.availableSeconds) * F;
    let k = "pass";
    return g ? k = "blocked" : (!p.timeKnown || s.availableSeconds === null && p.ticks > 0n) && (k = "unknown"), {
      id: s.id,
      state: k,
      availableSeconds: s.availableSeconds,
      // Exact load as a string in 1/10000-second ticks. Null means incomplete.
      usedTicks: p.timeKnown ? p.ticks.toString() : null,
      minimumTicks: p.ticks.toString()
    };
  }), d = n ? e.gates.filter((s) => s.state === "fail").map((s) => s.id) : [], r = n ? e.gates.filter((s) => s.state === "unknown").map((s) => s.id) : [];
  let f = "pass";
  d.length || a.some((s) => s.state === "blocked") ? f = "blocked" : (r.length || a.some((s) => s.state === "unknown")) && (f = "unknown");
  const c = n === 0 ? 0n : e.unitPriceCents === null ? null : BigInt(e.unitPriceCents) * BigInt(n) * C, l = i && c !== null ? c - o : null;
  return {
    units: n,
    status: f,
    pools: a,
    failedGates: d,
    unknownGates: r,
    revenueCents: c === null ? null : x(c, C),
    costCents: i ? x(o, C) : null,
    profitCents: l === null ? null : x(l, C),
    unitCostCents: i && n > 0 ? x(o, C * BigInt(n)) : null,
    coversCosts: l === null ? null : l >= 0n
  };
}
function se(e) {
  ne(e);
  const n = M(e, e.requestedUnits), t = { engineVersion: Z, currency: e.currency, requested: n, feasible: null };
  if (n.status === "pass") return { ...t, feasible: n };
  if (n.failedGates.length) return { ...t, feasible: M(e, 0) };
  let o = 0, i = e.requestedUnits;
  for (; o < i; ) {
    const a = Math.ceil((o + i) / 2), d = M(e, a).status;
    if (d === "unknown") return t;
    d === "pass" ? o = a : i = a - 1;
  }
  return { ...t, feasible: M(e, o) };
}
const W = "This record never stated a per-unit cost. Contribution and break-even stay withheld until someone declares it excluded (no charge), zero, a known amount, or unknown.";
function ie(e) {
  return typeof e == "number" && Number.isFinite(e) ? e : null;
}
function oe(e) {
  const n = ie(e.variableCentsPerUnit), t = e.variableBasis ?? null;
  return t === "known" ? n === null ? {
    basis: "unknown",
    cents: null,
    engineValue: null,
    diagnostic: "This card says the per-unit cost is known but records no amount, so the cost stays unknown."
  } : { basis: "known", cents: n, engineValue: n, diagnostic: null } : t === "excluded" ? n !== null ? {
    basis: "unknown",
    cents: null,
    engineValue: null,
    diagnostic: "This card excludes the per-unit cost but still records an amount; the amount is ignored and the cost stays unknown."
  } : { basis: "excluded", cents: null, engineValue: void 0, diagnostic: null } : t === "unknown" ? n !== null ? {
    basis: "unknown",
    cents: null,
    engineValue: null,
    diagnostic: "This card marks the per-unit cost unknown but still records an amount; the amount is ignored."
  } : { basis: "unknown", cents: null, engineValue: null, diagnostic: null } : t === "legacy_unspecified" ? { basis: "legacy_unspecified", cents: null, engineValue: null, diagnostic: W } : n !== null ? { basis: "known", cents: n, engineValue: n, diagnostic: null } : {
    basis: "legacy_unspecified",
    cents: null,
    engineValue: null,
    diagnostic: W
  };
}
const ae = /* @__PURE__ */ new Set(["demand", "process", "economics"]);
function v(e) {
  return typeof e == "number" && Number.isFinite(e) ? e : null;
}
function re(e) {
  return e === "pass" || e === "fail" || e === "unknown" ? e : null;
}
function ue(e, n, t) {
  const o = [], i = (u, m) => ({
    scenario: null,
    result: null,
    diagnostics: [...o, { severity: "error", code: u, message: m }],
    processIds: []
  }), a = e.find((u) => u.data.family === "demand"), d = e.find((u) => u.data.family === "economics");
  if (!a) return i("missing_demand", "Add one demand card so the route has a volume.");
  if (!d) return i("missing_economics", "Add one economics card so the route has a payer.");
  const r = e.filter((u) => ae.has(u.data.family)).map((u) => ({ id: u.id, kind: u.data.family })), f = n.filter((u) => u.relation === "flows_to").map((u) => ({
    source: u.source,
    target: u.target,
    relation: u.relation,
    sourceHandle: u.sourceHandle ?? void 0,
    targetHandle: u.targetHandle ?? void 0
  }));
  let c;
  try {
    c = ee(r, f);
  } catch (u) {
    return i("topology", u instanceof Error ? u.message : "The route is not serial.");
  }
  const l = [], s = /* @__PURE__ */ new Set();
  for (const u of e) {
    if (u.data.family !== "constraint") continue;
    const m = u.data.resourceId ?? u.id;
    if (s.has(m)) {
      o.push({
        severity: "note",
        code: "duplicate_resource",
        message: `Two constraint cards describe “${m}”; the first availability is used.`
      });
      continue;
    }
    s.add(m), l.push({ id: m, availableSeconds: v(u.data.availableSeconds) });
  }
  if (l.length === 0)
    return i("missing_resource", "Add a capacity card and assign the process to its pool.");
  const p = /* @__PURE__ */ new Map();
  for (const u of n) {
    if (u.relation !== "uses_resource") continue;
    const m = e.find((b) => b.id === u.source);
    !m || m.data.family !== "constraint" || p.set(u.target, m.data.resourceId ?? m.id);
  }
  const g = [];
  for (const u of c) {
    const m = e.find((J) => J.id === u);
    if (!m) return i("missing_process", `The route references a missing process ${u}.`);
    const b = m.data, y = b.batchSize;
    if (typeof y != "number" || !Number.isInteger(y) || y <= 0)
      return i("batch_size", `“${b.title}” needs a whole batch size greater than zero.`);
    const h = b.resourceId ?? "", S = p.get(u);
    if (S && h && S !== h)
      return i(
        "resource_mismatch",
        `“${b.title}” is wired to “${S}” but its pool field says “${h}”. Reconcile the wire or the field.`
      );
    !S && h && o.push({
      severity: "note",
      code: "missing_resource_wire",
      message: `“${b.title}” has no resource wire; the pool field “${h}” is used.`
    });
    const P = S ?? h;
    if (!P || !s.has(P))
      return i(
        "unassigned_pool",
        `“${b.title}” draws from “${P || "no pool"}”, which no capacity card defines.`
      );
    g.push({
      id: u,
      resourceId: P,
      activeSeconds: v(b.activeSeconds),
      setupSeconds: v(b.setupSeconds),
      batchSize: y,
      reworkBps: v(b.reworkBps),
      rateCentsPerHour: v(b.rateCentsPerHour),
      unitCents: v(b.unitCents),
      repeatCents: v(b.repeatCents),
      setupCents: v(b.setupCents)
    });
  }
  const k = { pass: 0, unknown: 1, fail: 2 }, T = /* @__PURE__ */ new Map(), A = /* @__PURE__ */ new Map();
  for (const u of e)
    for (const m of u.data.gates ?? []) {
      const b = re(m.state);
      if (!b) return i("gate_state", `Gate “${m.id}” has no pass, fail or unknown state.`);
      const y = T.get(m.id);
      if (y === void 0) {
        T.set(m.id, b), A.set(m.id, [u.data.title]);
        continue;
      }
      const h = A.get(m.id) ?? [];
      h.includes(u.data.title) || h.push(u.data.title), A.set(m.id, h);
      const S = k[b] > k[y] ? b : y;
      b !== y && o.push({
        severity: "error",
        code: "gate_conflict",
        message: `“${m.id}” is recorded as ${y} and ${b} on ${h.join(", ")}. The stricter state (${S}) is used; swapping card order cannot release the work.`
      }), T.set(m.id, S);
    }
  const I = [...T].map(([u, m]) => ({ id: u, state: m })), D = v(a.data.promisedDays), _ = v(a.data.buyerMaxDays), Y = T.get("delivery_window");
  if (D !== null || _ !== null || Y !== void 0) {
    const u = D === null || _ === null ? "unknown" : D <= _ ? "pass" : "fail", m = T.get("delivery_window");
    if (m === void 0)
      I.push({ id: "delivery_window", state: u });
    else if (u === "unknown") {
      const b = I.find((h) => h.id === "delivery_window"), y = k[m] > k.unknown ? m : "unknown";
      b ? b.state = y : I.push({ id: "delivery_window", state: y }), o.push({
        severity: "error",
        code: "delivery_window_unrecorded",
        message: `The recorded delivery_window approval says ${m}, but the branch does not record ${D === null && _ === null ? "a promise or a buyer deadline" : D === null ? "a promise" : "a buyer deadline"}. The gate stays unknown until both are recorded; an approval is not a deadline.`
      });
    } else if (u !== m) {
      const b = k[u] > k[m] ? u : m, y = I.find((h) => h.id === "delivery_window");
      y && (y.state = b), o.push({
        severity: "error",
        code: "delivery_window_conflict",
        message: `The recorded delivery_window approval says ${m}, but the promise of ${D ?? "unknown"} days against a ${_ ?? "unknown"}-day deadline says ${u}. The stricter state (${b}) is used.`
      });
    }
  }
  const Q = d.data.currency === "USD" ? "USD" : "CAD", q = oe(d.data);
  q.diagnostic && o.push({
    severity: "note",
    code: q.basis === "legacy_unspecified" ? "variable_cost_legacy" : "variable_cost_inconsistent",
    message: q.diagnostic
  });
  const O = {
    currency: Q,
    requestedUnits: t,
    unitPriceCents: v(a.data.unitPriceCents),
    fixedWeeklyCents: v(d.data.fixedWeeklyCents),
    variableCentsPerUnit: q.engineValue,
    resources: l,
    gates: I,
    steps: g
  };
  try {
    const u = se(O);
    return { scenario: O, result: u, diagnostics: o, processIds: c };
  } catch (u) {
    return {
      scenario: O,
      result: null,
      diagnostics: [
        ...o,
        {
          severity: "error",
          code: "simulation",
          message: u instanceof Error ? u.message : "The scenario was rejected."
        }
      ],
      processIds: c
    };
  }
}
function L(e) {
  const n = e.nodes.map((i) => ({
    id: i.id,
    type: "card",
    position: i.position,
    data: i.data
  })), t = e.edges.map((i) => ({
    id: i.id,
    source: i.source,
    target: i.target,
    sourceHandle: i.sourceHandle ?? void 0,
    targetHandle: i.targetHandle ?? void 0,
    relation: i.relation,
    ...i.contextLabel ? { contextLabel: i.contextLabel } : {}
  })), o = n.find((i) => i.data.family === "demand");
  return {
    nodes: n,
    edges: t,
    requestedUnits: typeof o?.data.requestedUnits == "number" ? o.data.requestedUnits : 0
  };
}
function X(e, n) {
  const t = [];
  return e.projection.result || t.push(`${e.name} has no computable route.`), n.projection.result || t.push(`${n.name} has no computable route.`), e.currency !== n.currency && t.push("The currencies differ."), e.requestedUnits !== n.requestedUnits && t.push(`The requested volumes differ (${e.requestedUnits} vs ${n.requestedUnits}).`), e.perspective !== n.perspective && t.push("The payer perspectives differ."), e.buyerMaxDays !== n.buyerMaxDays && t.push("The buyer's mandatory deadline differs."), (e.cohort ?? "") !== (n.cohort ?? "") && t.push("The eligible cohorts differ."), (e.unitOfWork ?? "") !== (n.unitOfWork ?? "") && t.push(
    `The units of work differ (${e.unitOfWork ?? "unnamed"} vs ${n.unitOfWork ?? "unnamed"}).`
  ), (e.period ?? "") !== (n.period ?? "") && t.push(
    `The observation periods differ (${e.period ?? "unnamed"} vs ${n.period ?? "unnamed"}).`
  ), (e.committedLoad ?? "") !== (n.committedLoad ?? "") && t.push("The committed load differs."), (e.qualityFloor ?? "") !== (n.qualityFloor ?? "") && t.push(
    `The quality or service floors differ (${e.qualityFloor ?? "unnamed"} vs ${n.qualityFloor ?? "unnamed"}).`
  ), (e.outcomeDefinition ?? "") !== (n.outcomeDefinition ?? "") && t.push(
    `The outcome definitions differ (${e.outcomeDefinition ?? "unnamed"} vs ${n.outcomeDefinition ?? "unnamed"}).`
  ), { comparable: t.length === 0, reasons: t };
}
function K(e) {
  const n = e.projection.result;
  return !n || e.served === null || n.requested.failedGates.length > 0 ? !1 : n.requested.status !== "unknown";
}
function N(e) {
  return e.poolLoads.filter((n) => n.exceeds).map((n) => n.id);
}
function de(e, n) {
  return !e.bindingPool || !n.bindingPool || e.bindingPool === n.bindingPool ? null : `the two routes bind on different pools (${e.bindingPool} and ${n.bindingPool}), so "operator minutes" is not the same measure on each side`;
}
function le(e, n) {
  const t = X(e, n);
  if (!t.comparable)
    return {
      verdict: "undetermined",
      dominates: !1,
      basis: [],
      missing: [],
      reason: `No dominance claim: ${t.reasons.join(" ")}`
    };
  const o = de(e, n);
  if (o)
    return {
      verdict: "undetermined",
      dominates: !1,
      basis: [],
      missing: [],
      reason: `No dominance claim: ${o}.`
    };
  if (!e.projection.result || !n.projection.result)
    return {
      verdict: "undetermined",
      dominates: !1,
      basis: [],
      missing: [],
      reason: "No dominance claim: one side has no computed result."
    };
  const i = (s) => {
    if (s === null) return null;
    const p = Number(s);
    return Number.isFinite(p) ? p : null;
  }, a = e.promisedDays !== null || n.promisedDays !== null || e.buyerMaxDays !== null || n.buyerMaxDays !== null, d = e.contributionCents !== null || n.contributionCents !== null, r = [
    { name: "served units", left: e.served, right: n.served, higher: !0, required: !0 },
    {
      name: "weekly contribution",
      left: i(e.contributionCents),
      right: i(n.contributionCents),
      higher: !0,
      required: d
    },
    {
      name: "operator minutes",
      left: i(e.minutesTicks),
      right: i(n.minutesTicks),
      higher: !1,
      required: !0
    },
    {
      name: "promise days",
      left: e.promisedDays,
      right: n.promisedDays,
      higher: !1,
      required: a
    }
  ], f = r.filter((s) => s.required).flatMap((s) => {
    const p = [];
    return s.left === null && p.push(`${e.name} ${s.name}`), s.right === null && p.push(`${n.name} ${s.name}`), p;
  });
  if (f.length > 0)
    return {
      verdict: "undetermined",
      dominates: !1,
      basis: [],
      missing: f,
      reason: `Dominance is undetermined: ${f.join(", ")} ${f.length === 1 ? "is" : "are"} unknown, and a missing mandatory measure cannot count as at least as good.`
    };
  const c = [], l = [];
  for (const s of r) {
    if (s.left === null || s.right === null) continue;
    const p = s.higher ? s.left : -s.left, g = s.higher ? s.right : -s.right;
    p > g ? c.push(s.name) : p < g && l.push(s.name);
  }
  if (c.length === 0 && l.length === 0)
    return {
      verdict: "tie",
      dominates: !1,
      basis: [],
      missing: [],
      reason: "The routes tie on every chosen measure; a tie is a valid answer."
    };
  if (c.length > 0 && l.length === 0) {
    if (!K(e) || N(e).length > 0) {
      const s = N(e);
      return {
        verdict: "undetermined",
        dominates: !1,
        basis: c,
        missing: [],
        reason: `${e.name} is better on ${c.join(", ")} but cannot serve the requested ${e.requestedUnits} units` + (s.length > 0 ? ` (over capacity: ${s.join(", ")})` : "") + ", so it cannot dominate a feasible route."
      };
    }
    return {
      verdict: "left",
      dominates: !0,
      basis: c,
      missing: [],
      reason: `${e.name} dominates ${n.name}: feasible, at least as good on every chosen measure and better on ${c.join(", ")}.`
    };
  }
  if (l.length > 0 && c.length === 0) {
    if (!K(n) || N(n).length > 0) {
      const s = N(n);
      return {
        verdict: "undetermined",
        dominates: !1,
        basis: l,
        missing: [],
        reason: `${n.name} is better on ${l.join(", ")} but cannot serve the requested ${n.requestedUnits} units` + (s.length > 0 ? ` (over capacity: ${s.join(", ")})` : "") + ", so it cannot dominate a feasible route."
      };
    }
    return {
      verdict: "right",
      dominates: !0,
      basis: l,
      missing: [],
      reason: `${n.name} dominates ${e.name}: feasible, at least as good on every chosen measure and better on ${l.join(", ")}.`
    };
  }
  return {
    verdict: "tradeoff",
    dominates: !1,
    basis: [...c, ...l],
    missing: [],
    reason: `${e.name} is better on ${c.join(", ")}; ${n.name} is better on ${l.join(", ")}. Neither route dominates; the trade-off is the decision.`
  };
}
function z(e) {
  const n = Number(e.usedTicks ?? e.minimumTicks ?? 0);
  if (e.availableSeconds === null || e.availableSeconds === void 0) return 0;
  const t = Number(e.availableSeconds);
  return !Number.isFinite(t) || t <= 0 ? n > 0 ? Number.POSITIVE_INFINITY : 0 : n / t;
}
function j(e) {
  const n = e, t = n?.feasible?.pools ?? n?.requested?.pools ?? [];
  return t.length === 0 ? null : t.reduce((o, i) => {
    const a = z(i) - z(o);
    return Math.abs(a) > 1e-12 ? a > 0 ? i : o : String(i.id ?? "") < String(o.id ?? "") ? i : o;
  });
}
function G(e) {
  const n = ue(e.nodes, e.edges, e.requestedUnits), t = n.result, o = e.nodes.find((a) => a.data.family === "economics"), i = e.nodes.find((a) => a.data.family === "demand");
  return {
    name: e.name,
    nodes: e.nodes,
    edges: e.edges,
    requestedUnits: e.requestedUnits,
    projection: n,
    served: t?.feasible?.units ?? null,
    contributionCents: t?.feasible?.profitCents ?? null,
    minutesTicks: j(t)?.usedTicks ?? j(t)?.minimumTicks ?? null,
    bindingPool: j(t)?.id ?? null,
    status: t?.requested.status ?? null,
    currency: t?.currency ?? "CAD",
    perspective: o?.data.perspective ?? "shop",
    buyerMaxDays: typeof i?.data.buyerMaxDays == "number" ? i.data.buyerMaxDays : null,
    promisedDays: typeof i?.data.promisedDays == "number" ? i.data.promisedDays : null,
    cohort: i?.data.cohort?.trim() ? i.data.cohort.trim() : null,
    unitOfWork: i?.data.unitOfWork?.trim() ? i.data.unitOfWork.trim() : null,
    period: i?.data.period?.trim() ? i.data.period.trim() : null,
    committedLoad: i?.data.committedLoad?.trim() ? i.data.committedLoad.trim() : null,
    qualityFloor: i?.data.qualityFloor?.trim() ? i.data.qualityFloor.trim() : null,
    outcomeDefinition: i?.data.outcomeDefinition?.trim() ? i.data.outcomeDefinition.trim() : null,
    owners: Array.from(
      new Set(
        e.nodes.filter((a) => a.data.family === "process").map((a) => a.data.owner || a.data.actor || "unassigned")
      )
    ),
    openAssumptions: e.nodes.reduce((a, d) => {
      let r = 0;
      d.data.family === "process" && typeof d.data.activeSeconds != "number" && (r += 1), d.data.family === "constraint" && typeof d.data.availableSeconds != "number" && (r += 1), d.data.family === "demand" && typeof d.data.unitPriceCents != "number" && (r += 1), d.data.family === "evidence" && (d.data.review ?? "assumed") !== "supported" && (r += 1);
      for (const f of Object.values(d.data.provenance ?? {}))
        (f === "unknown" || f === "disputed") && (r += 1);
      for (const f of d.data.gates ?? []) f.state === "unknown" && (r += 1);
      return a + r;
    }, 0),
    pools: (t?.requested.pools ?? []).map((a) => ({
      id: a.id,
      state: a.state,
      used: B(a.usedTicks ?? a.minimumTicks),
      available: a.availableSeconds === null ? "unknown" : B(a.availableSeconds * 1e4),
      // The numeric load is what makes a per-pool delta possible; the label
      // alone cannot say how much throughput was exchanged for time where.
      usedMinutes: a.usedTicks === null || a.usedTicks === void 0 ? null : Number(a.usedTicks) / 6e5
    })),
    // Handbook 6.5: a route is feasible only when it can release work. The
    // first pool cannot stand for the branch — the AP case at 48 reviewer
    // minutes has a comfortable clerk pool and an overloaded reviewer pool, and
    // the overloaded one is the decision.
    poolLoads: (t?.requested.pools ?? []).map((a) => {
      const d = a.usedTicks ?? a.minimumTicks, r = d == null ? null : Number(d) / 6e5, f = a.availableSeconds === null ? null : Number(a.availableSeconds) / 60;
      return {
        id: a.id,
        usedMinutes: r,
        availableMinutes: f,
        state: a.state,
        exceeds: a.state === "blocked" || r !== null && f !== null && r > f
      };
    })
  };
}
function R(e, n) {
  if (e === null || n === null) return null;
  const t = n - e;
  return `${t > 0 ? "+" : ""}${t}`;
}
function ce(e, n, t) {
  if (e === null || n === null) return null;
  const o = Number(n) - Number(e);
  return Number.isFinite(o) ? `${o > 0 ? "+" : ""}${V(o, t)}` : null;
}
function me(e, n) {
  const { comparable: t, reasons: o } = X(e, n), i = [
    "title",
    "actor",
    "owner",
    "activeSeconds",
    "setupSeconds",
    "batchSize",
    "rateCentsPerHour",
    "unitCents",
    "availableSeconds",
    "unitPriceCents",
    "fixedWeeklyCents",
    "promisedDays",
    "buyerMaxDays",
    "resourceId",
    "perspective"
  ], a = [];
  for (const r of e.nodes) {
    const f = n.nodes.find((c) => c.id === r.id);
    if (!f) {
      a.push({
        nodeId: r.id,
        title: r.data.title,
        field: "card",
        left: "present",
        right: "removed"
      });
      continue;
    }
    for (const c of i) {
      const l = r.data[c], s = f.data[c], p = (g) => g == null || g === "" ? "unknown" : String(g);
      p(l) !== p(s) && a.push({
        nodeId: r.id,
        title: r.data.title,
        field: c,
        left: p(l),
        right: p(s)
      });
    }
  }
  for (const r of n.nodes)
    e.nodes.some((f) => f.id === r.id) || a.push({
      nodeId: r.id,
      title: r.data.title,
      field: "card",
      left: "removed",
      right: "present"
    });
  const d = [
    {
      label: "Served units",
      left: e.served === null ? "unknown" : String(e.served),
      right: n.served === null ? "unknown" : String(n.served),
      delta: R(e.served, n.served)
    },
    {
      label: "Weekly contribution",
      left: V(e.contributionCents, e.currency),
      right: V(n.contributionCents, n.currency),
      delta: ce(e.contributionCents, n.contributionCents, e.currency)
    },
    {
      label: "Operator minutes",
      left: B(e.minutesTicks),
      right: B(n.minutesTicks),
      delta: e.minutesTicks && n.minutesTicks ? `${(Number(n.minutesTicks) - Number(e.minutesTicks)) / 6e5 > 0 ? "+" : ""}${((Number(n.minutesTicks) - Number(e.minutesTicks)) / 6e5).toFixed(1)}` : null
    },
    // One row per pool: a design can release clerk minutes and add reviewer
    // minutes, and the single "operator minutes" figure hides that exchange.
    ...e.pools.map((r) => {
      const f = n.pools.find((s) => s.id === r.id) ?? null, c = r.usedMinutes, l = f?.usedMinutes ?? null;
      return {
        label: `Minutes — ${r.id}`,
        left: r.used,
        right: f?.used ?? "unknown",
        delta: c === null || l === null ? null : `${l - c > 0 ? "+" : ""}${(l - c).toFixed(1)}`
      };
    }),
    {
      label: "Requested",
      left: e.status ? E(e.status) : "not computed",
      right: n.status ? E(n.status) : "not computed",
      delta: null
    },
    {
      label: "Service promise",
      left: e.promisedDays === null ? "unknown" : `${e.promisedDays} days`,
      right: n.promisedDays === null ? "unknown" : `${n.promisedDays} days`,
      delta: null
    },
    {
      label: "Buyer deadline",
      left: e.buyerMaxDays === null ? "unknown" : `${e.buyerMaxDays} days`,
      right: n.buyerMaxDays === null ? "unknown" : `${n.buyerMaxDays} days`,
      delta: null
    },
    {
      label: "Unit of work",
      left: e.unitOfWork ?? "unnamed",
      right: n.unitOfWork ?? "unnamed",
      delta: null
    },
    {
      label: "Observation period",
      left: e.period ?? "unnamed",
      right: n.period ?? "unnamed",
      delta: null
    },
    {
      label: "Quality floor",
      left: e.qualityFloor ?? "unnamed",
      right: n.qualityFloor ?? "unnamed",
      delta: null
    },
    {
      label: "Outcome definition",
      left: e.outcomeDefinition ?? "unnamed",
      right: n.outcomeDefinition ?? "unnamed",
      delta: null
    },
    {
      label: "Owners",
      left: e.owners.length ? e.owners.join(", ") : "unassigned",
      right: n.owners.length ? n.owners.join(", ") : "unassigned",
      delta: null
    },
    {
      label: "Open assumptions",
      left: String(e.openAssumptions),
      right: String(n.openAssumptions),
      delta: R(e.openAssumptions, n.openAssumptions)
    },
    {
      label: "Pools",
      left: e.pools.length === 0 ? "unknown" : e.pools.map((r) => `${r.id}: ${r.used}/${r.available} (${r.state})`).join(" · "),
      right: n.pools.length === 0 ? "unknown" : n.pools.map((r) => `${r.id}: ${r.used}/${r.available} (${r.state})`).join(" · "),
      delta: null
    }
  ];
  return {
    rows: t ? d : d.map((r) => ({ ...r, delta: null })),
    comparable: t,
    reasons: o,
    nodeChanges: a
  };
}
function fe(e) {
  const n = L(e.baseline), t = L(e.candidate), o = G({
    name: e.baseline_name || "baseline",
    nodes: n.nodes,
    edges: n.edges,
    requestedUnits: n.requestedUnits
  }), i = G({
    name: e.candidate_name || "candidate",
    nodes: t.nodes,
    edges: t.edges,
    requestedUnits: t.requestedUnits
  }), a = me(o, i), d = le(o, i);
  return {
    comparable: a.comparable,
    reasons: a.reasons,
    verdict: d.verdict,
    verdict_reason: d.reason,
    rows: a.rows,
    currency: i.currency,
    requested_units: t.requestedUnits
  };
}
export {
  fe as evaluateRun
};
