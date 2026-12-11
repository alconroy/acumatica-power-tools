// Pure in-memory multi-field Pinboard for the Inspect tab.
// Collects only verified/exposed metadata (never guesses from control IDs and
// never carries business field values) for Generic Inquiry, Import Scenario, or
// REST Endpoint specs.

import type { CapturedValue, FieldContext } from './types';

export interface PinboardEntry {
  key: string;
  screenId: string;
  view: string;
  dac: string;
  field: string;
  dataType: string;
  label: string;
  binding: string;
}

const available = (v: CapturedValue): string => (v.state === 'available' && v.value ? v.value.trim() : '');

export function pinEntryFromInspection(ctx: FieldContext): PinboardEntry {
  const screenId = available(ctx.page.screenId);
  const view = available(ctx.view);
  const dac = available(ctx.dac);
  const field = available(ctx.field);
  const dataType = available(ctx.dataType);
  const label = available(ctx.label);
  const binding = available(ctx.binding);
  const key = [screenId, view, dac, field, binding, label, available(ctx.controlId)].join('|');
  return { key, screenId, view, dac, field, dataType, label, binding };
}

function mdCell(text: string): string {
  return text.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

export function pinboardToMarkdown(entries: readonly PinboardEntry[]): string {
  const headers = ['Screen ID', 'View', 'DAC', 'Field', 'Type', 'Label', 'Binding'];
  const lines = [
    `| ${headers.join(' | ')} |`,
    `| ${headers.map(() => '---').join(' | ')} |`,
    ...entries.map(e =>
      `| ${[e.screenId, e.view, e.dac, e.field, e.dataType, e.label, e.binding].map(mdCell).join(' | ')} |`
    ),
  ];
  return lines.join('\n') + '\n';
}

function csvCell(value: string): string {
  let s = value ?? '';
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function pinboardToCsv(entries: readonly PinboardEntry[]): string {
  const headers = ['Screen ID', 'View', 'DAC', 'Field', 'Type', 'Label', 'Binding'];
  const rows = [
    headers,
    ...entries.map(e => [e.screenId, e.view, e.dac, e.field, e.dataType, e.label, e.binding]),
  ];
  return rows.map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
