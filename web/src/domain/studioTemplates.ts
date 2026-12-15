import type { Assumption, DomainKpi, NodeContext, StudioImport, StudioStart } from "./studio";
import type { CardData } from "./types";

type Step = {
  title: string; seconds: number; repeatBps: number; failure: string;
  input: string; output: string; why: string; question: string;
};

/** Fictional starting hypotheses. No prompt parsing, external inference or claimed measured rates. */
const cases = {
  service: {
    title: "Service business · repair bookings", mode: "business",
    demand: "Repair requests", unit: "booking", owner: "Service coordinator",
    volume: 160, staff: 2, hours: 20, price: 12_000, rate: 3_600, materials: 2_000,
    first: {
      title: "Check work order", seconds: 240, repeatBps: 1_500, failure: "Missing site details",
      input: "Service request", output: "Complete work order",
      why: "A confirmed location prevents a wasted visit.",
      question: "How many requests needed a second call for site details last week?",
    },
    second: {
      title: "Book the technician", seconds: 660, repeatBps: 800, failure: "Reschedule conflict",
      input: "Complete work order", output: "Confirmed appointment",
      why: "The coordinator checks route and technician availability together.",
      question: "How many appointments did the team have to book a second time?",
    },
    money: "Booking contribution", backlog: "Unbooked requests",
  },
  enterprise: {
    title: "Enterprise sales · quote desk", mode: "workflow",
    demand: "Quote requests", unit: "quote", owner: "Sales operations",
    volume: 85, staff: 2, hours: 18, price: 35_000, rate: 5_500, materials: 7_500,
    first: {
      title: "Reconcile deal terms", seconds: 540, repeatBps: 1_800, failure: "Legacy tool re-key",
      input: "CRM opportunity", output: "Validated deal terms",
      why: "Finance needs the signed terms, not the latest CRM draft.",
      question: "Which terms get copied manually between the CRM and quote tool?",
    },
    second: {
      title: "Review discount", seconds: 1_020, repeatBps: 1_000, failure: "Discount revision",
      input: "Validated deal terms", output: "Reviewed quote",
      why: "A second check catches discounts outside the agreed band.",
      question: "How often did a reviewer send a quote back for repricing?",
    },
    money: "Quote desk contribution", backlog: "Quotes left to review",
  },
  role: {
    title: "Target job role · implementation analyst", mode: "career",
    demand: "Onboarding tickets", unit: "ticket", owner: "Implementation analyst",
    volume: 38, staff: 1, hours: 24, price: null, rate: 4_000, materials: 0,
    first: {
      title: "Clarify requirements", seconds: 900, repeatBps: 2_000, failure: "Missing acceptance test",
      input: "Client ticket", output: "Testable requirement",
      why: "A clear pass condition prevents building the wrong workflow.",
      question: "Which requirement most often needs a follow-up with the client?",
    },
    second: {
      title: "Verify configuration", seconds: 1_440, repeatBps: 1_200, failure: "Retest after correction",
      input: "Testable requirement", output: "Verified configuration",
      why: "A realistic sample catches errors before handoff.",
      question: "Which configuration failure most often triggers a second test?",
    },
    money: "Ticket contribution", backlog: "Unfinished tickets",
  },
} as const;

function stepCard(step: Step, owner: string, rate: number): CardData {
  return {
    family: "process", title: step.title, actor: owner, owner,
    failure: step.failure, artifactIn: step.input, artifactOut: step.output, resourceId: "team",
    batchSize: 1, activeSeconds: step.seconds, setupSeconds: 0, reworkBps: step.repeatBps,
    rateCentsPerHour: rate, unitCents: 0, repeatCents: 0, setupCents: 0,
  };
}

function context(why: string, tax: string, question: string): NodeContext {
  return { why_insiders_keep_it: why, hidden_tax: tax, discovery_question: question };
}
function stepContext(step: Step): NodeContext {
  return context(step.why, step.failure + " consumes another pass through this step.", step.question);
}

export function studioTemplate({ template, lens, prompt }: StudioStart): StudioImport<Assumption> {
  const c = cases[template];
  const seconds = c.hours * 3_600;
  const confidence: StudioImport<Assumption>["confidence"] = {};
  function card(id: string, x: number, y: number, data: CardData) {
    const fields = confidence[id] = {} as Record<string, Assumption>;
    const provenance: CardData["provenance"] = {};
    for (const [key, value] of Object.entries(data)) {
      if (typeof value !== "number" && value !== null) continue;
      fields[key] = { kind: value === null ? "missing" : "base_rate" };
      provenance[key] = value === null ? "unknown" : "assumed";
    }
    return { id, type: "card" as const, position: { x, y }, data: { ...data, tag: "Assumed", provenance } };
  }
  function edge(source: string, target: string, resource = false) {
    return {
      id: source + "-" + target, source, target,
      relation: resource ? "uses_resource" as const : "flows_to" as const,
      sourceHandle: resource ? "resource_out" : "volume_out",
      targetHandle: resource ? "resource_in" : "volume_in",
    };
  }
  const labor: DomainKpi = {
    label: "Team time needed", binding: "pool_demand_seconds", pool_id: "team", unit: "seconds",
    why_it_matters: "Shows the work required for all requests, including another pass on rework. Not elapsed time.",
  };
  const backlog: DomainKpi = {
    label: c.backlog, binding: "deferred_cases", unit: "cases",
    why_it_matters: "Requests the team cannot finish this week still need a plan or a new commitment.",
  };
  const margin: DomainKpi = {
    label: c.money, binding: "contribution_cents", unit: "currency",
    why_it_matters: "Modeled fees less the listed costs for completed work. Not cash collected or payroll savings.",
  };
  return {
    version: 1, title: prompt.trim() || c.title, mode: c.mode, lens,
    graph: {
      schema_version: 2,
      nodes: [
        card("demand", 0, 0, {
          family: "demand", title: c.demand, requestedUnits: c.volume,
          unitLabel: c.unit, unitPriceCents: c.price, decisionOwner: c.owner,
          outcomeDefinition: c.second.output, period: "One week",
          detail: "Illustrative assumptions only. Price means the fee for one completed " + c.unit + ".",
        }),
        card("check", 320, 0, stepCard(c.first, c.owner, c.rate)),
        card("finish", 640, 0, stepCard(c.second, c.owner, c.rate)),
        card("outcome", 960, 0, {
          family: "economics", title: c.second.output, perspective: c.owner, currency: "CAD",
          fixedWeeklyCents: 0, variableCentsPerUnit: c.materials, variableBasis: "known",
          detail: "Illustrative direct costs, excluding overhead. No assumption that released time becomes cash.",
        }),
        card("capacity", 480, 270, {
          family: "constraint", title: c.owner, resourceId: "team",
          resourceLabel: c.hours + " available hours per person per week", availableSeconds: c.staff * seconds,
        }),
      ],
      edges: [edge("demand", "check"), edge("check", "finish"), edge("finish", "outcome"),
        edge("capacity", "check", true), edge("capacity", "finish", true)],
    },
    domain_kpis: lens === "role_mastery" ? [labor, backlog]
      : lens === "client_pitch" ? [backlog, template === "role" ? labor : margin] : [margin, labor],
    staffing: { constraint_id: "capacity", seconds_per_person: seconds },
    node_context: {
      demand: context("One week makes workloads comparable.", "Duplicate requests inflate the queue.",
        "How many distinct requests arrived in the last full week?"),
      check: stepContext(c.first), finish: stepContext(c.second),
      capacity: context("Both steps share one team.", "Interruptions reduce time available to the queue.",
        "How many hours per person were actually reserved for this work last week?"),
      outcome: context("Only finished work counts toward the modeled fee.", "A finished item may not be billable.",
        "Which completed items earn a fee, and how much is actually collected?"),
    },
    shadow_work: [c.first, c.second].map((step, i) => ({
      node_id: i === 0 ? "check" : "finish", label: step.failure, confidence: "base_rate",
    })),
    confidence,
  };
}
