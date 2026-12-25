/** The light network palette copied from portograph. Paint does not decide geometry. */
export interface PillPaint { fill: string; stroke: string; text: string }
export interface NodeClassStyle { hue: Record<200 | 500 | 700 | 800, string> }
export interface LinkClassStyle { stroke: string; dash?: string; cap?: 'round' }
export type PortRoleStyle = { kind: 'filled'; fill: string; text: string } | { kind: 'outlined'; stroke: string };
export type PortStatusStyle = { kind: 'stroke'; stroke: string; dash?: string; fill?: string; text?: string } | { kind: 'fade'; opacity: number };
export const NETWORK_THEME = { light: {
  "background": "#f2f2f3",
  "group": {
    "fill": "#eef6ff",
    "fillOpacity": 0.55,
    "stroke": "#94bce3",
    "dash": "none",
    "text": "#416180"
  },
  "node": {
    "fill": "#ffffff",
    "stroke": "#749dc4",
    "text": "#1d1f20",
    "description": "#5d5d60"
  },
  "tile": {
    "fill": "#597ea3",
    "stroke": "#416180"
  },
  "glyph": "#ffffff",
  "pill": {
    "fill": "#d6ebff",
    "stroke": "#749dc4",
    "text": "#2c455d"
  },
  "link": {
    "stroke": "#2c455d",
    "label": "#5d5d60",
    "multiplicity": "#416180"
  },
  "legend": {
    "text": "#424244"
  },
  "overlay": {
    "stroke": "#7b7fc4",
    "opacity": 0.7,
    "mark": "#7b7fc4"
  }
} };
export type ThemePaint = typeof NETWORK_THEME.light;
/** The link classes that draw a logical overlay. */
export const OVERLAY_CLASSES: readonly string[] = ['flow', 'sync', 'signal'];

export const NETWORK_NODE_CLASSES: ReadonlyArray<readonly [string, NodeClassStyle]> = [
  [
    "provider",
    {
      "hue": {
        "200": "#dfe3f0",
        "500": "#7f8aa9",
        "700": "#4c5573",
        "800": "#353c55"
      }
    }
  ],
  [
    "router",
    {
      "hue": {
        "200": "#cfe9ec",
        "500": "#4f9aa6",
        "700": "#2f6670",
        "800": "#20484f"
      }
    }
  ],
  [
    "tbr",
    {
      "hue": {
        "200": "#e0e1f6",
        "500": "#7b7fc4",
        "700": "#4d5190",
        "800": "#363966"
      }
    }
  ],
  [
    "rr",
    {
      "hue": {
        "200": "#e8e4dc",
        "500": "#9a9184",
        "700": "#625b50",
        "800": "#46413a"
      }
    }
  ]
];
export const NETWORK_LINK_CLASSES: ReadonlyArray<readonly [string, LinkClassStyle]> = [
  [
    "default",
    {
      "stroke": "#2c455d"
    }
  ],
  [
    "dotted",
    {
      "stroke": "#2f6670",
      "dash": "1 3",
      "cap": "round"
    }
  ],
  [
    "dashed",
    {
      "stroke": "#4d5190",
      "dash": "4 4"
    }
  ],
  [
    "signal",
    {
      "stroke": "#4d5190",
      "dash": "4 4"
    }
  ]
];
export const NETWORK_PORT_ROLES: ReadonlyArray<readonly [string, PortRoleStyle]> = [
  [
    "uplink",
    {
      "kind": "filled",
      "fill": "#94bce3",
      "text": "#2c455d"
    }
  ],
  [
    "downlink",
    {
      "kind": "filled",
      "fill": "#d6ebff",
      "text": "#2c455d"
    }
  ],
  [
    "peer",
    {
      "kind": "filled",
      "fill": "#c4c6ea",
      "text": "#363966"
    }
  ],
  [
    "mgmt",
    {
      "kind": "filled",
      "fill": "#d3cdc1",
      "text": "#46413a"
    }
  ],
  [
    "lag",
    {
      "kind": "filled",
      "fill": "#a9d6db",
      "text": "#20484f"
    }
  ],
  [
    "loopback",
    {
      "kind": "outlined",
      "stroke": "#94bce3"
    }
  ]
];
export const NETWORK_PORT_STATUS: ReadonlyArray<readonly [string, PortStatusStyle]> = [
  [
    "up",
    {
      "kind": "stroke",
      "stroke": "#2c455d"
    }
  ],
  [
    "down",
    {
      "kind": "stroke",
      "stroke": "#597ea3",
      "dash": "2 2"
    }
  ],
  [
    "admin-down",
    {
      "kind": "stroke",
      "stroke": "#98989b",
      "dash": "2 2",
      "fill": "#e7e7ea",
      "text": "#5d5d60"
    }
  ],
  [
    "degraded",
    {
      "kind": "stroke",
      "stroke": "#1d1f20",
      "dash": "none"
    }
  ],
  [
    "unused",
    {
      "kind": "fade",
      "opacity": 0.45
    }
  ]
];
const WASH_PALETTE: readonly string[] = [
  "#dfe3f0",
  "#cfe9ec",
  "#e0e1f6",
  "#e8e4dc",
  "#d9ecd6",
  "#f3dce0",
  "#f1e6cc",
  "#d6ebff",
  "#e6dcf0",
  "#f6dcd0",
  "#e4eccc",
  "#d2eee3"
];

export const nodeClassStyle = (name: string | undefined): NodeClassStyle | undefined => NETWORK_NODE_CLASSES.find(([key]) => key === name)?.[1];
export function nodeClassPaint(style: NodeClassStyle) {
  const h = style.hue;
  return { tile: { fill: h[500], stroke: h[700] }, glyph: '#ffffff', pill: { fill: h[200], stroke: h[500], text: h[800] } };
}
export function mixHex(base: string, over: string, amount: number): string {
  const channel = (hex: string, at: number) => parseInt(hex.slice(1 + at * 2, 3 + at * 2), 16);
  return '#' + [0, 1, 2].map(at => Math.round(channel(base, at) * (1 - amount) + channel(over, at) * amount).toString(16).padStart(2, '0')).join('');
}
export function backdropColour(paint: ThemePaint, depth: number): string {
  let colour = paint.background;
  for (let level = 0; level < depth; level++) colour = mixHex(colour, paint.group.fill, paint.group.fillOpacity);
  return colour;
}
export const nodeBodyFill = (style: NodeClassStyle): string => mixHex(NETWORK_THEME.light.node.fill, style.hue[200], 0.75);
export function washToken(value: string | undefined): string | undefined {
  const tokens = (value ?? '').split(/\s+/).filter(Boolean);
  const rank = (token: string) => NETWORK_NODE_CLASSES.findIndex(([name]) => name === token);
  return tokens.filter(t => rank(t) >= 0).sort((a, b) => rank(b) - rank(a))[0] ?? tokens.find(t => /^[A-Za-z_][\w-]*$/.test(t));
}
export function washAssignment(values: readonly (string | undefined)[]): ReadonlyMap<string, number> {
  const own = [...new Set(values.map(washToken).filter((t): t is string => t !== undefined))].filter(t => !nodeClassStyle(t));
  const first = NETWORK_NODE_CLASSES.length;
  return new Map(own.map((token, i) => [token, first + i % (WASH_PALETTE.length - first)]));
}
export const washFillAt = (at: number): string => mixHex(NETWORK_THEME.light.node.fill, WASH_PALETTE[at]!, 0.75);
export function linkStyleClass(value: string | undefined): string | undefined {
  const rank = (token: string) => NETWORK_LINK_CLASSES.findIndex(([name]) => name === token && name !== 'default');
  return (value ?? '').split(/\s+/).filter(t => rank(t) >= 0).sort((a, b) => rank(b) - rank(a))[0];
}
export function portRolePaint(style: PortRoleStyle): { fill: string; text: string; stroke?: never } | { fill: 'none'; stroke: string; text?: never } {
  return style.kind === 'filled' ? { fill: style.fill, text: style.text } : { fill: 'none', stroke: style.stroke };
}
