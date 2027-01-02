import { describe, expect, it } from 'vitest';
import {
  CONTEXT,
  confirmOurs,
  MARKER_NAME,
  MARKER_NAMESPACE,
  newId,
  ownerMarker,
  RefusedError,
} from '../ci/prove/guard.ts';

describe('confirmOurs', () => {
  const ours = { context: CONTEXT, localId: 'abc', clusterId: 'abc' };

  it('passes for the cluster the runner created and stamped', () => {
    expect(() => confirmOurs(ours)).not.toThrow();
  });

  it('refuses any other context, even with a matching stamp', () => {
    expect(() => confirmOurs({ ...ours, context: 'prod' })).toThrow(RefusedError);
    // The context name a real cluster is most likely to carry.
    expect(() => confirmOurs({ ...ours, context: 'kubernetes-admin@kubernetes' })).toThrow(
      RefusedError,
    );
    // A look-alike kind cluster with a different name is still not ours.
    expect(() => confirmOurs({ ...ours, context: 'kind-other' })).toThrow(RefusedError);
  });

  it('refuses when the runner did not create a cluster this run', () => {
    expect(() => confirmOurs({ ...ours, localId: null })).toThrow(/no local marker/);
    expect(() => confirmOurs({ ...ours, localId: '' })).toThrow(/no local marker/);
  });

  it('refuses a cluster that carries no stamp', () => {
    expect(() => confirmOurs({ ...ours, clusterId: null })).toThrow(/no owner stamp/);
    expect(() => confirmOurs({ ...ours, clusterId: '' })).toThrow(/no owner stamp/);
  });

  it('refuses a stamp from a different run', () => {
    expect(() => confirmOurs({ ...ours, clusterId: 'xyz' })).toThrow(/different run/);
  });

  it('never matches an empty stamp to an empty local marker', () => {
    // Both missing must not look like agreement.
    expect(() => confirmOurs({ context: CONTEXT, localId: '', clusterId: '' })).toThrow(
      RefusedError,
    );
  });

  it('explains itself', () => {
    expect(() => confirmOurs({ ...ours, clusterId: 'xyz' })).toThrow(
      /refusing to run the proof on this cluster/,
    );
  });
});

describe('ownerMarker', () => {
  it('stamps the marker namespace with the id', () => {
    expect(ownerMarker('the-id')).toEqual({
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: MARKER_NAME, namespace: MARKER_NAMESPACE },
      data: { id: 'the-id' },
    });
  });
});

describe('newId', () => {
  it('gives a fresh id each time', () => {
    expect(newId()).not.toEqual(newId());
  });
});
