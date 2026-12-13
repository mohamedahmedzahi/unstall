import { describe, expect, it } from 'vitest';
import {
  domainBlocked,
  registerGiveUp,
  registerRecovery,
} from '../src/core/circuit';
import { DOMAIN_CIRCUIT_BREAKER } from '../src/core/constants';
import type { DomainCircuit } from '../src/core/types';

const NOW = 1_000_000;

describe('domain circuit breaker', () => {
  it('stays closed below the threshold', () => {
    const domains: Record<string, DomainCircuit> = {};
    for (let i = 0; i < DOMAIN_CIRCUIT_BREAKER - 1; i++) {
      registerGiveUp(domains, 'cdn.example', NOW);
    }
    expect(domainBlocked(domains, 'cdn.example', NOW + 1000)).toBe(false);
  });

  it('opens at the threshold and closes after the cooldown', () => {
    const domains: Record<string, DomainCircuit> = {};
    for (let i = 0; i < DOMAIN_CIRCUIT_BREAKER; i++) {
      registerGiveUp(domains, 'cdn.example', NOW);
    }
    expect(domainBlocked(domains, 'cdn.example', NOW + 1000)).toBe(true);
    const circuit = domains['cdn.example'];
    expect(circuit).toBeDefined();
    expect(domainBlocked(domains, 'cdn.example', circuit!.until + 1)).toBe(false);
  });

  it('only affects the offending host', () => {
    const domains: Record<string, DomainCircuit> = {};
    for (let i = 0; i < DOMAIN_CIRCUIT_BREAKER; i++) {
      registerGiveUp(domains, 'bad.example', NOW);
    }
    expect(domainBlocked(domains, 'good.example', NOW + 1000)).toBe(false);
  });

  it('closes when a download from the host recovers', () => {
    const domains: Record<string, DomainCircuit> = {};
    for (let i = 0; i < DOMAIN_CIRCUIT_BREAKER; i++) {
      registerGiveUp(domains, 'cdn.example', NOW);
    }
    registerRecovery(domains, 'cdn.example');
    expect(domainBlocked(domains, 'cdn.example', NOW + 1000)).toBe(false);
  });
});
