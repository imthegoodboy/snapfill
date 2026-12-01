import { BASE, HUB, REPO_URL, UNICHAIN } from "../lib/chains";
import { AddressLink } from "./TxLink";

const CONTRACTS = [
  { name: "SnapfillHub (reactive contract)", network: "Reactive Lasna", address: HUB.address, explorer: HUB.explorer },
  { name: "SnapfillSpoke", network: BASE.name, address: BASE.spoke, explorer: BASE.explorer },
  { name: "SnapfillSpoke", network: UNICHAIN.name, address: UNICHAIN.spoke, explorer: UNICHAIN.explorer },
  { name: "tUSD test token", network: BASE.name, address: BASE.token, explorer: BASE.explorer },
  { name: "tUSD test token", network: UNICHAIN.name, address: UNICHAIN.token, explorer: UNICHAIN.explorer },
];

export function HowItWorks() {
  return (
    <section className="how" id="how" aria-labelledby="how-h">
      <div className="wrap">
        <h2 id="how-h">How settlement works</h2>
        <div className="roles">
          <div>
            <h3>
              <span className="dot base" aria-hidden="true" />
              You
            </h3>
            <p>
              Lock tUSD on one chain and say who receives it on the other. The deposit waits in the Snapfill contract on
              that chain until a solver delivers or the deadline passes.
            </p>
          </div>
          <div>
            <h3>
              <span className="dot unichain" aria-hidden="true" />A solver
            </h3>
            <p>
              Anyone holding tUSD on the other chain can deliver your output to your recipient. The first delivery wins
              and earns the 0.1% difference.
            </p>
          </div>
          <div>
            <h3>
              <span className="dot hub" aria-hidden="true" />
              The Reactive hub
            </h3>
            <p>
              A contract on Reactive Network that watches both chains. When it sees a delivery matching your order, it
              orders the contract holding your deposit to repay the solver. That takes seconds, not hours.
            </p>
          </div>
        </div>

        <ul className="guarantees">
          <li>
            <strong>Your deposit has two exits, no more.</strong>
            <span>To the solver after a delivery that matches your order exactly, or back to you if nobody delivers in time.</span>
          </li>
          <li>
            <strong>Only the hub can release it.</strong>
            <span>The deposit contract accepts repayment orders only through Reactive's callback proxy, signed for the hub's address.</span>
          </li>
          <li>
            <strong>A delivery can't be faked or reused.</strong>
            <span>
              The order id commits to every detail: tokens, amounts, recipient, both chains and the deadline. A second delivery
              of the same order is rejected.
            </span>
          </li>
          <li>
            <strong>Nothing is paid twice.</strong>
            <span>If a repayment is sent again, the deposit contract ignores the duplicate.</span>
          </li>
          <li>
            <strong>If Reactive Network were down, you can still leave.</strong>
            <span>One day after the deadline you can take your deposit back yourself, without the hub.</span>
          </li>
        </ul>

        <table className="contracts">
          <caption className="sr-only">Deployed contracts</caption>
          <thead>
            <tr>
              <th scope="col">Contract</th>
              <th scope="col">Network</th>
              <th scope="col">Address</th>
              <th scope="col" className="hide-sm">
                Source
              </th>
            </tr>
          </thead>
          <tbody>
            {CONTRACTS.map((c) => (
              <tr key={`${c.network}${c.address}${c.name}`}>
                <td>{c.name}</td>
                <td>{c.network}</td>
                <td>
                  <AddressLink explorer={c.explorer} address={c.address} />
                </td>
                <td className="hide-sm">
                  <a href={`https://sourcify.dev/#/lookup/${c.address}`} target="_blank" rel="noreferrer noopener">
                    Verified on Sourcify
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="hint">
          Code, tests and measured latency: <a href={REPO_URL}>github.com/imthegoodboy/snapfill</a>
        </p>
      </div>
    </section>
  );
}
