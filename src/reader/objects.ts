import { type Reader, ShapeError } from './fields.ts';
import {
  LABEL_OPERATORS,
  type Binding,
  type Container,
  type HostFolder,
  type LabelSelector,
  type PolicyRule,
  type Role,
  type Secret,
  type ServiceAccount,
  type Subject,
  type Workload,
  type WorkloadKind,
} from './model.ts';

export interface Id {
  namespace: string;
  name: string;
}

export function readServiceAccount(id: Id, object: Reader): ServiceAccount {
  return { ...id, mountsToken: object.optionalFlag('automountServiceAccountToken') };
}

export function readRole(kind: Role['kind'], id: Id, object: Reader): Role {
  const rules = object.objects('rules').map((rule): PolicyRule => ({
    verbs: rule.texts('verbs'),
    apiGroups: rule.texts('apiGroups'),
    resources: rule.texts('resources'),
    resourceNames: rule.texts('resourceNames'),
  }));
  return {
    kind,
    namespace: kind === 'Role' ? id.namespace : null,
    name: id.name,
    labels: object.object('metadata').textMap('labels'),
    // The rest are web addresses such as /healthz, which lead nowhere.
    rules: rules.filter((rule) => rule.resources.length > 0),
    collects:
      kind === 'ClusterRole'
        ? object.object('aggregationRule').objects('clusterRoleSelectors').map(readSelector)
        : [],
  };
}

function readSelector(selector: Reader): LabelSelector {
  return {
    labels: selector.textMap('matchLabels'),
    expressions: selector.objects('matchExpressions').map((expression) => {
      const written = expression.text('operator');
      const operator = LABEL_OPERATORS.find((known) => known === written);
      if (!operator) throw new ShapeError('a label selector has an unknown operator');
      return { key: expression.text('key'), operator, values: expression.texts('values') };
    }),
  };
}

export function readBinding(kind: Binding['kind'], id: Id, object: Reader): Binding {
  const roleRef = object.object('roleRef');
  const roleKind = roleRef.text('kind');
  if (roleKind !== 'ClusterRole' && (roleKind !== 'Role' || kind === 'ClusterRoleBinding')) {
    throw new ShapeError(`roleRef.kind does not fit a ${kind}`);
  }
  const namespace = kind === 'RoleBinding' ? id.namespace : null;
  return {
    kind,
    namespace,
    name: id.name,
    role: { kind: roleKind, name: roleRef.text('name') },
    subjects: object.objects('subjects').map((subject) => readSubject(subject, namespace)),
  };
}

function readSubject(subject: Reader, bindingNamespace: string | null): Subject {
  const kind = subject.text('kind');
  const name = subject.text('name');
  if (kind === 'User' || kind === 'Group') return { kind, name };
  if (kind === 'ServiceAccount') {
    // Without a namespace, Kubernetes uses the binding's own.
    const namespace = subject.optionalText('namespace') || bindingNamespace;
    return { kind, name, namespace: namespace ?? subject.text('namespace') };
  }
  throw new ShapeError('a subject is not a User, Group or ServiceAccount');
}

export function readSecret(id: Id, object: Reader): Secret {
  const type = object.optionalText('type') ?? 'Opaque';
  const annotations = object.object('metadata').object('annotations');
  return {
    ...id,
    type,
    tokenOf:
      type === 'kubernetes.io/service-account-token'
        ? annotations.optionalText('kubernetes.io/service-account.name')
        : null,
  };
}

export function readWorkload(kind: WorkloadKind, id: Id, object: Reader): Workload {
  const owner = object
    .object('metadata')
    .objects('ownerReferences')
    .find((reference) => reference.flag('controller'));
  const spec = object.object('spec');
  const pod = podSpec(kind, spec);
  const volumes = pod.objects('volumes');
  const folders = hostFolders(volumes);
  const containers = ['initContainers', 'containers', 'ephemeralContainers'].flatMap((key) =>
    pod.objects(key).map((container) => readContainer(container, folders)),
  );
  if (containers.length === 0) throw new ShapeError('it has no containers');

  return {
    kind,
    ...id,
    owner: owner ? { kind: owner.text('kind'), name: owner.text('name') } : null,
    replicas: spec.optionalNumber('replicas'),
    // The second is the old name of the first. Kubernetes still accepts it.
    serviceAccount:
      pod.optionalText('serviceAccountName') || pod.optionalText('serviceAccount') || 'default',
    mountsToken: pod.optionalFlag('automountServiceAccountToken'),
    projectsToken: volumes.some((volume) =>
      volume
        .object('projected')
        .objects('sources')
        .some((source) => source.has('serviceAccountToken')),
    ),
    hostPID: pod.flag('hostPID'),
    hostNetwork: pod.flag('hostNetwork'),
    hostIPC: pod.flag('hostIPC'),
    containers,
  };
}

function podSpec(kind: WorkloadKind, spec: Reader): Reader {
  if (kind === 'Pod') return spec;
  if (kind === 'CronJob') {
    return spec.object('jobTemplate').object('spec').object('template').object('spec');
  }
  return spec.object('template').object('spec');
}

function hostFolders(volumes: Reader[]): Map<string, string> {
  const folders = new Map<string, string>();
  for (const volume of volumes) {
    if (volume.has('hostPath')) {
      folders.set(volume.text('name'), volume.object('hostPath').text('path'));
    }
  }
  return folders;
}

function readContainer(container: Reader, folders: Map<string, string>): Container {
  const security = container.object('securityContext');
  const mounts = container.objects('volumeMounts').flatMap((mount): HostFolder[] => {
    const path = folders.get(mount.text('name'));
    if (path === undefined) return [];
    // With subPathExpr the real folder depends on a variable, so assume the whole volume.
    const subPath = mount.optionalText('subPath');
    return [{ path: subPath ? joinPath(path, subPath) : path, readOnly: mount.flag('readOnly') }];
  });
  // A whole disk handed over as a device is as good as its folder.
  const devices = container.objects('volumeDevices').flatMap((device): HostFolder[] => {
    const path = folders.get(device.text('name'));
    return path === undefined ? [] : [{ path, readOnly: false }];
  });
  return {
    name: container.text('name'),
    privileged: security.flag('privileged'),
    addedCapabilities: security.object('capabilities').texts('add'),
    hostFolders: [...mounts, ...devices],
  };
}

function joinPath(folder: string, subPath: string): string {
  return `${folder.replace(/\/+$/, '')}/${subPath}`;
}
