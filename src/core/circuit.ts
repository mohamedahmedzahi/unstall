import { DOMAIN_CIRCUIT_BREAKER, DOMAIN_CIRCUIT_COOLDOWN_MS } from './constants';
import type { DomainCircuit } from './types';

/** True while the host's circuit is open — no auto-retries for it. */
export function domainBlocked(
  domains: Record<string, DomainCircuit>,
  host: string,
  now: number,
): boolean {
  const circuit = domains[host];
  if (!circuit) return false;
  return circuit.count >= DOMAIN_CIRCUIT_BREAKER && now < circuit.until;
}

/** Record one exhausted (given-up) download for a host. */
export function registerGiveUp(
  domains: Record<string, DomainCircuit>,
  host: string,
  now: number,
): void {
  const circuit = domains[host] ?? { count: 0, until: 0 };
  circuit.count += 1;
  if (circuit.count >= DOMAIN_CIRCUIT_BREAKER) {
    circuit.until = now + DOMAIN_CIRCUIT_COOLDOWN_MS;
  }
  domains[host] = circuit;
}

/** A download on this host moved again — the host is healthy, close the circuit. */
export function registerRecovery(
  domains: Record<string, DomainCircuit>,
  host: string,
): void {
  delete domains[host];
}
