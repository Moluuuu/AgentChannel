import { Type } from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { visibleWidth } from '@earendil-works/pi-tui';
import { installPiAdapter } from '../../src/adapters/pi/adapter.mjs';
import { defaultHub, registerProject } from '../../src/core/registry.mjs';

export default function (pi: ExtensionAPI) {
  installPiAdapter(pi, Type, { visibleWidth, publishProject: (root: string) => registerProject(defaultHub(), root) });
}
