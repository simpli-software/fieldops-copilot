// Rovo actions exposed through the rovo:mcp module. Inputs arrive as top-level payload fields.
import { serviceAs } from '../lib/forge.js';
import { safely } from '../lib/errors.js';

export const getAssetHistory = (payload) =>
  safely(() => serviceAs('app').getAssetHistory({ assetId: payload?.assetId, currentKey: payload?.issueKey ?? null }));

export const findRepairSop = (payload) =>
  safely(() => serviceAs('app').findRepairSop({ assetType: payload?.assetType, symptom: payload?.symptom }));

export const logDiagnosticSignoff = (payload) =>
  safely(() =>
    serviceAs('app').logDiagnosticSignoff({
      issueKey: payload?.issueKey,
      technician: payload?.technician,
      completedSteps: payload?.completedSteps,
      partsNeeded: payload?.partsNeeded,
      source: 'mcp',
    }),
  );
