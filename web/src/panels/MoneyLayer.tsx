import { moneyChain } from "../domain/layers";
import type { Projection } from "../domain/project";
import type { RoutedSummary } from "../domain/routedSummary";
import type { BoardNode } from "../domain/types";

/**
 * W5b: the Money layer's chain. Projected contribution and observed cash have
 * separate fields on purpose; a route that fits is not a receipt.
 */
export function MoneyLayer({
  nodes,
  summary,
  projection,
}: {
  nodes: BoardNode[];
  summary: RoutedSummary | null;
  projection: Projection;
}) {
  const chain = moneyChain(nodes, summary, projection);
  return (
    <div id="money-layer" data-layer="money" aria-label="Money layer">
      <ol className="money-chain">
        <li id="money-payer">
          <span className="money-chain__step">Payer</span>
          <strong>{chain.payer}</strong>
        </li>
        <li id="money-offer">
          <span className="money-chain__step">Offer</span>
          <strong>{chain.offer}</strong>
        </li>
        <li id="money-invoice">
          <span className="money-chain__step">Invoice</span>
          <strong>{chain.invoice}</strong>
        </li>
        <li id="money-receipt">
          <span className="money-chain__step">Receipt</span>
          <strong>{chain.receipt}</strong>
        </li>
      </ol>
      <dl className="money-measures">
        <div>
          <dt>Projected contribution</dt>
          <dd id="money-projected">{chain.projected}</dd>
        </div>
        <div>
          <dt>Observed cash</dt>
          <dd id="money-observed">{chain.observedCash}</dd>
        </div>
      </dl>
      <p className="hint">{chain.note}</p>
    </div>
  );
}
