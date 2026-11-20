import { Type } from '@earendil-works/pi-ai';
import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { installPiAdapter } from '../../pi-adapter.mjs';

export default function (pi: ExtensionAPI) {
  installPiAdapter(pi, Type);
}
