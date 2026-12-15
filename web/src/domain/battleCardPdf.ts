import type { PDFFont } from "pdf-lib";
import type { BattleCard } from "./battleCard";

/** Letter, vector text. The renderer cannot access a graph, private labels,
 * editor store, source records or a sharing ticket. All dimensions are pt. */
export async function renderCard(card: BattleCard): Promise<Uint8Array<ArrayBuffer>> {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create({ updateMetadata: false });
  doc.setTitle("AXIOM | Executive Battle Card");
  const page = doc.addPage([612, 792]);
  const regular = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const ink = rgb(.075, .12, .16), grey = rgb(.29, .345, .395), light = rgb(.82, .85, .865);
  const teal = rgb(.01, .38, .33), mint = rgb(.49, .92, .79), warm = rgb(.65, .28, .12);
  const white = rgb(1, 1, 1), wash = rgb(.952, .963, .97), green = rgb(.898, .961, .943);
  const line = (x: number, y: number, x2: number, y2: number, color = light, thickness = .7) =>
    page.drawLine({ start: { x, y: 792 - y }, end: { x: x2, y: 792 - y2 }, color, thickness });
  const box = (x: number, top: number, width: number, height: number, color = wash) =>
    page.drawRectangle({ x, y: 792 - top - height, width, height, color });
  const plain = (value: string) => value.replace(/[\u2010-\u2015\u2212]/g, "-").replaceAll("≥", ">=").replaceAll("·", "/").replace(/[\u00a0\u202f]/g, " ");
  function text(value: string, x: number, baseline: number, width: number, size: number,
    font: PDFFont = regular, color = ink, align: "left" | "right" | "center" = "left") {
    const data = plain(value);
    const measured = font.widthOfTextAtSize(data, size);
    const pt = measured > width ? size * width / measured : size;
    const space = width - font.widthOfTextAtSize(data, pt);
    if (pt < 6.5 || x < 0 || x + width > 612 || baseline < pt || baseline > 790) {
      throw new Error("This card needs more space. Check the modeled values.");
    }
    page.drawText(data, { x: x + (align === "center" ? space / 2 : align === "right" ? space : 0),
      y: 792 - baseline, font, size: pt, color });
  }
  function answer(value: string, baseline: number) {
    const words = plain(value).split(" ");
    const rows: string[] = [];
    let current = "";
    for (const word of words) {
      const next = current ? current + " " + word : word;
      if (current && regular.widthOfTextAtSize(next, 10.2) > 424) { rows.push(current); current = word; }
      else current = next;
    }
    rows.push(current);
    if (rows.length > 2) throw new Error("The modeled counter needs more space.");
    rows.forEach((row, i) => text(row, 155, baseline + i * 13.4, 424, 10.2, regular, grey));
  }
  function section(n: string, title: string, detail: string, y: number) {
    text(n, 32, y - 1, 17, 9, bold, teal);
    text(title, 54, y, 214, 14, bold);
    text(detail, 272, y, 308, 9, regular, grey, "right");
  }
  function arrow(x: number, end: number, y: number) {
    line(x, y, end, y, grey);
    line(end - 3, y - 2.2, end, y, grey);
    line(end - 3, y + 2.2, end, y, grey);
  }

  // Publication mark and status are deliberately independent of a trust
  // badge. No saved claim about survival, authority or demand is exported.
  line(33, 40, 40, 25, teal, 2.7);
  line(40, 25, 47, 40, teal, 2.7);
  line(38, 36, 47, 36, teal, 2.2);
  text("AXIOM", 54, 37, 45, 12, bold);
  line(106, 26, 106, 40);
  text(card.method.toUpperCase() + "  /  WEEKLY MODEL", 117, 36, 200, 9, bold, grey);
  text(card.synthetic ? "SYNTHETIC  /  TRAINING CASE" : "MODELED  /  NOT FIELD EVIDENCE",
    362, 36, 218, 9, bold, card.synthetic ? warm : grey, "right");
  text("Executive Battle Card", 32, 79, 364, 29, bold);
  text((card.matched ? "Matched parent" : "Current only") + "  /  " + card.currency,
    396, 77, 184, 10.2, bold, teal, "right");
  text(card.intro, 33, 101, 546, 12.5, regular, grey);

  box(32, 119, 548, 75, ink);
  card.stats.forEach((metric, i) => {
    const x = 44 + i * 137;
    if (i) line(x - 12, 132, x - 12, 181, grey);
    text(metric.label, x, 138, 114, 9.5, regular, light);
    text(metric.value, x, 160, 114, 17.5, bold, i ? white : mint);
    const reference = metric.prior === null
      ? card.matched ? "Measure changed" : "Current only" : "Before: " + metric.prior;
    text(reference, x, 179, 114, 9.2, regular, light);
  });

  section("01", "Workflow", "witness" in card ? "Stages reached / resource-seconds, not elapsed time"
    : "Requested mix and base work per case, not elapsed time", 222);
  function map(row: BattleCard["after"], y: number, label: string, active: boolean) {
    const tint = active ? green : wash;
    const tone = active ? teal : grey;
    function node(x: number, w: number, top: string, bottom: string, emphasis = false) {
      box(x, y - 19, w, 38, tint);
      text(top, x + 5, y - 3, w - 10, 9.8, emphasis ? bold : regular, emphasis ? tone : ink, "center");
      text(bottom, x + 5, y + 10, w - 10, 9.1, emphasis ? regular : bold, emphasis ? grey : ink, "center");
    }
    text(label, 32, y - 8, 69, 11, bold, tone);
    text(row.peak, 32, y + 4, 69, 8.8, regular, grey);
    text(row.pressure, 32, y + 15, 69, 9.2, bold, tone);
    node(110, 70, row.source, row.count);
    arrow(183, 195, y);
    if (row.kind === "routed") {
      node(198, 83, row.work, row.split);
      line(284, y, 290, y, grey);
      line(290, y - 12, 290, y + 12, grey);
      for (const [offset, content] of [[-12, row.standard], [12, row.exception]] as const) {
        arrow(290, 298, y + offset);
        box(301, y + offset - 10, 138, 20, tint);
        text(content, 306, y + offset + 3.3, 128, 9.5, bold, ink, "center");
        line(442, y + offset, 449, y + offset, grey);
      }
      line(449, y - 12, 449, y + 12, grey);
      arrow(449, 458, y);
    } else if (row.kind === "plan") {
      node(198, 113, "Decision 1", row.first);
      arrow(314, 326, y);
      node(329, 110, "Decision 2", row.second);
      arrow(442, 458, y);
    } else {
      node(198, 113, row.work, row.touch + " base");
      arrow(314, 326, y);
      node(329, 110, "Release check", row.gates);
      arrow(442, 458, y);
    }
    node(461, 119, row.served + " served", "Outcome / " + row.held, true);
  }

  if (card.before) map(card.before, 259, "Before", false);
  else {
    box(32, 239, 548, 40);
    text("No before map", 44, 263, 110, 10.5, bold, grey);
    text("mix" in card ? card.mix : "Only the current revision can be used. A change in throughput is not established.",
      155, 263, 412, 10.2, regular, grey);
  }
  map(card.after, 320, card.before ? "After" : "Current", true);
  if ("movement" in card && card.movement) text(card.movement, 32, 351, 548, 9, regular, grey);
  line(32, 357, 580, 357);
  text("witness" in card ? "Case outcomes" : "Constraint chain", 32, 376, 110, 10.3, bold);
  text(card.chain.text, 155, 376, 425, 10.3, bold, card.chain.active ? warm : teal);
  line(32, 389, 580, 389);

  if ("witness" in card) {
    const { title, detail, claims, message } = card.witness;
    section("02", title, detail, 407);
    if (!claims.length) {
      box(32, 420, 548, 42);
      text(message, 44, 445, 524, 10.5, regular, grey);
    } else {
      // The same operation uses pre-debit balances; weekly totals are
      // shown separately. A withheld partner did not consume its share.
      const cols = [32, 109, 154, 212, 263, 342, 421, 499, 580];
      const labels = ["Pool", "Need", "Left before", "Charged", "State", "Week plan", "Capacity", "Confirmed"];
      const y = 425;
      labels.forEach((caption, i) => text(caption, cols[i], y, cols[i + 1] - cols[i] - 5, 9, bold, grey));
      line(32, y + 4, 580, y + 4);
      const hint = claims.length <= 2;
      line(333, y - 9, 333, hint ? 454 : 471);
      claims.forEach((row, i) => {
        const values = [row.pool, row.need, row.left, row.charged, row.state, row.plan, row.capacity, row.used];
        values.forEach((value, j) => {
          const color = j === 4 ? value === "Charged" ? teal : warm : j > 4 ? grey : ink;
          text(value, cols[j], y + 15 + i * (hint ? 12 : 10.3), cols[j + 1] - cols[j] - 5, 9.4, j === 4 ? bold : regular, color);
        });
      });
      if (hint) text(message, 32, 470, 548, 9.2, regular, grey);
    }
  } else {
    section("02", "X-Ray", "Current revision / missing evidence stays unknown", 415);
    card.checks.forEach(({ label, state }, i) => {
      const x = 32 + i * 92;
      const color = state === "Flag" ? warm : state === "Unknown" ? grey : teal;
      text(label, x, 440, 85, 9.5, regular, grey);
      box(x, 451, 5, 9, color);
      text(state, x + 10, 459, 75, 10.4, bold, color);
    });
  }
  line(32, 478, 580, 478);
  section("03", "Room-killer objections", "Node / question / modeled counter", 505);
  card.objections.forEach(({ node, question, answer: counter }, i) => {
    const top = 533 + i * 66;
    text("0" + (i + 1), 32, top, 17, 9, bold, teal);
    text(node, 54, top, 91, 10, bold, grey);
    text(question, 155, top, 424, 11.6, bold);
    answer(counter, top + 16);
    if (i < 2) line(32, top + 45, 580, top + 45);
  });

  line(32, 726, 580, 726, ink, 1);
  text("Scope", 32, 746, 60, 9.5, bold);
  text("Calculated from the approved export inputs. Not measured savings, a forecast or permission to release work.",
    81, 746, 499, 9.3, regular, grey);
  text("AXIOM     /     DECISION BRIEF", 32, 768, 300, 8.5, bold, grey);
  text("1  /  1", 512, 768, 68, 9, bold, grey, "right");

  return Uint8Array.from(await doc.save({ useObjectStreams: false, addDefaultPage: false }));
}
