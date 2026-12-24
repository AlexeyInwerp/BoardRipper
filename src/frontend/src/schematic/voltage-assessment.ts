/**
 * Compare a technician-supplied measured rail voltage with a technician- or
 * datasheet-supplied acceptable range. This module deliberately contains no
 * board-family voltage defaults and never invents expected values.
 */
export type VoltageAssessmentStatus =
  | 'unconfigured'
  | 'not_measured'
  | 'below_range'
  | 'within_range'
  | 'above_range'
  | 'invalid_input';

export interface VoltageAssessmentInput {
  expectedMinV: number | null;
  expectedMaxV: number | null;
  measuredV: number | null;
}

export interface VoltageAssessment {
  status: VoltageAssessmentStatus;
  expectedMinV: number | null;
  expectedMaxV: number | null;
  measuredV: number | null;
  deltaFromRangeV: number | null;
  warning: string | null;
}

/**
 * Assessment is arithmetic only. The caller must obtain limits from the
 * applicable schematic/datasheet and measured voltage from a real instrument.
 */
export function assessRailVoltage(input: VoltageAssessmentInput): VoltageAssessment {
  const { expectedMinV, expectedMaxV, measuredV } = input;
  const base = { expectedMinV, expectedMaxV, measuredV };

  if (
    (expectedMinV !== null && !Number.isFinite(expectedMinV)) ||
    (expectedMaxV !== null && !Number.isFinite(expectedMaxV)) ||
    (measuredV !== null && !Number.isFinite(measuredV)) ||
    (expectedMinV !== null && expectedMinV < 0) ||
    (expectedMaxV !== null && expectedMaxV < 0) ||
    (measuredV !== null && measuredV < 0) ||
    (expectedMinV !== null && expectedMaxV !== null && expectedMinV > expectedMaxV)
  ) {
    return { ...base, status: 'invalid_input', deltaFromRangeV: null, warning: 'Voltage values must be finite, non-negative, and expected minimum must not exceed expected maximum.' };
  }

  if (expectedMinV === null || expectedMaxV === null) {
    return { ...base, status: 'unconfigured', deltaFromRangeV: null, warning: 'Expected voltage range is not configured. Do not infer a nominal value.' };
  }
  if (measuredV === null) {
    return { ...base, status: 'not_measured', deltaFromRangeV: null, warning: 'No measured voltage was supplied.' };
  }
  if (measuredV < expectedMinV) {
    return { ...base, status: 'below_range', deltaFromRangeV: measuredV - expectedMinV, warning: 'Measured voltage is below the supplied acceptable range; this does not identify the failed component.' };
  }
  if (measuredV > expectedMaxV) {
    return { ...base, status: 'above_range', deltaFromRangeV: measuredV - expectedMaxV, warning: 'Measured voltage is above the supplied acceptable range; this does not identify the failed component.' };
  }
  return { ...base, status: 'within_range', deltaFromRangeV: 0, warning: null };
}
