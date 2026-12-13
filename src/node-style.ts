import type {Node} from './schema.js';
import {NETWORK_NODE_CLASSES} from './render/network-theme.js';
/** Class icons of the older tool's network profile, exactly. A class that is not here has no default icon. */
export const CLASS_ICONS: Readonly<Record<string,string>> = {
  provider:'cloud', internet:'cloud', wan:'cloud', tbr:'switch',
  router:'router', rr:'server', backbone:'router', core:'router',
};
/** Profile node classes in declaration order, as in the older tool: a later class wins over an earlier one. */
const RANK = NETWORK_NODE_CLASSES.map(([name])=>name);
/**
 * The icon of a node. An explicit icon wins; an explicit empty icon hides the class icon. Of the class tokens that have an
 * icon, the profile class declared last wins, so the order of two profile classes changes nothing. Tokens that are not
 * profile classes (internet, wan, backbone, core) come after them, in the order of the class string.
 */
export function resolveNodeIcon(node: Pick<Node,'icon'|'class'>): string | undefined {
  if(node.icon!==undefined)return node.icon||undefined;
  const tokens=(node.class??'').split(/\s+/).filter(token=>Object.hasOwn(CLASS_ICONS,token));
  const token=[...tokens].sort((a,b)=>RANK.indexOf(b)-RANK.indexOf(a))[0];
  return token===undefined?undefined:CLASS_ICONS[token];
}
