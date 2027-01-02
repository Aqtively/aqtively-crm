import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

interface WorkerModule {
  parseCsv: (text: string) => string[][];
  parseTsv: (text: string) => string[][];
  parseMdyDate: (value: string) => string | null;
  decodeDbprRow: (cols: string[]) => Record<string, any> | null;
  buildCandidates: (rows: string[][], config: Record<string, unknown>, now?: Date, sourceKey?: string) => { scanned: number; candidates: Record<string, any>[] };
  buildSbaCandidates: (rows: string[][], config: Record<string, unknown>, now?: Date) => { scanned: number; candidates: Record<string, any>[] };
  resolveSbaUrls: (fetchImpl?: typeof fetch) => Promise<string[]>;
  parseJobBoardSpec: (spec: string) => { provider: string; token: string; label: string; url: string } | null;
  decodeAtsBoard: (board: Record<string, any>, payload: unknown) => Record<string, any>[];
  buildJobPostCandidates: (jobs: Record<string, any>[], config: Record<string, unknown>, now?: Date) => { scanned: number; candidates: Record<string, any>[] };
  buildGdeltGkgUrls: (config: Record<string, unknown>, now?: Date) => string[];
  extractZipFirstFile: (buffer: Buffer | Uint8Array) => Buffer;
  parseGkgArticles: (text: string, config: Record<string, unknown>) => { scanned: number; articles: Record<string, any>[] };
  decodeNewsArticle: (article: Record<string, any>, config: Record<string, unknown>, now?: Date) => Record<string, any> | null;
  buildNewsCandidates: (articles: Record<string, any>[], config: Record<string, unknown>, now?: Date) => { scanned: number; candidates: Record<string, any>[] };
  runJob: (
    job: { run_id: string; source_key: string; dataset_url: string; config: Record<string, unknown> },
    fetchImpl?: typeof fetch,
    now?: Date,
  ) => Promise<{ status: string; rows_scanned: number; candidates: Record<string, any>[] }>;
}

let worker: WorkerModule;

const NOW = new Date('2027-01-01T12:00:00Z');
const FLAG = 'x';

/** Build a 21-column DBPR construction row. */
function row(over: Partial<Record<number, string>> = {}): string[] {
  const base = ['06', 'CBC', 'DOE, JANE', '', '', '1 MAIN ST', '', '', 'TAMPA', 'FL', '33601', '52', '0000001', 'C', 'A', '12/15/2026', '12/15/2026', '08/31/2028', '', '', 'CBC0000001', ''];
  for (const [i, v] of Object.entries(over)) base[Number(i)] = v as string;
  return base;
}

beforeAll(async () => {
  const workerUrl = new URL('../../worker/signal_worker.mjs', import.meta.url).href;
  worker = (await import(workerUrl)) as WorkerModule;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('signal worker CSV and DBPR decoding', () => {
  it('parses quoted CSV with commas inside names and CRLF line ends', () => {
    const text = '"06","CBC","ERGLE, GERALD K","ACME, LLC","","1 MAIN ST","","","OCALA","FL","34471","52","0006261","C","A","","08/11/2026","08/31/2028","","","CBC006261",""\r\n' +
      '"06","CBC","CRACCHIOLO, SAM A JR","","","8483 GRAND PRIX LANE","","","BOYNTON BEACH","FL","33472","60","0015061","C","I","01/03/1980","09/29/2010","08/31/2028","","","CBC015061",""\r\n';
    const rows = worker.parseCsv(text);
    expect(rows).toHaveLength(2);
    expect(rows[0][2]).toBe('ERGLE, GERALD K');
    expect(rows[0][3]).toBe('ACME, LLC');
    expect(rows[0][20]).toBe('CBC006261');
    expect(rows[1][15]).toBe('01/03/1980');
  });

  it('parses MM/DD/YYYY dates and rejects bad dates', () => {
    expect(worker.parseMdyDate('01/04/1980')).toBe('1980-01-04');
    expect(worker.parseMdyDate('12/15/2026')).toBe('2026-12-15');
    expect(worker.parseMdyDate('')).toBeNull();
    expect(worker.parseMdyDate('13/40/2020')).toBeNull();
    expect(worker.parseMdyDate('2020-01-01')).toBeNull();
    expect(worker.parseMdyDate('02/30/2020')).toBeNull();
  });

  it('decodes a DBPR row to the fields the engine needs', () => {
    const decoded = worker.decodeDbprRow(row({ 2: 'WALTERS, DENNIS D', 3: 'BUILDING CONCEPTS OF TAMPA BAY, LLC', 15: '01/04/1980', 20: 'CBC006231' }));
    expect(decoded).toMatchObject({
      occupation_code: 'CBC',
      licensee_name: 'WALTERS, DENNIS D',
      dba: 'BUILDING CONCEPTS OF TAMPA BAY, LLC',
      address_line1: '1 MAIN ST',
      city: 'TAMPA',
      state: 'FL',
      zip: '33601',
      license_number: 'CBC006231',
      primary_status: 'C',
      secondary_status: 'A',
      original_date: '1980-01-04',
    });
    // Short rows and rows without a license number are skipped.
    expect(worker.decodeDbprRow(['06', 'CBC'])).toBeNull();
    expect(worker.decodeDbprRow(row({ 12: '', 20: '' }))).toBeNull();
    // Missing full license uses the short sequence.
    expect(worker.decodeDbprRow(row({ 20: '' }))?.license_number).toBe('0000001');
    // DBPR puts "INDIVIDUAL" in the DBA field when there is no business name.
    expect(worker.decodeDbprRow(row({ 3: 'INDIVIDUAL' }))?.dba).toBe('');
  });
});

describe('signal worker candidate detection', () => {
  const config = { cities: ['TAMPA'], zips: ['33617'], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds a new active license in the target city', () => {
    const rows = [row({ 2: 'NEW, OWNER', 3: 'NEW BUILDERS LLC', 15: '12/15/2026', 20: 'CBC099001' })];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW);
    expect(scanned).toBe(1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'license_new',
      external_id: 'CBC099001',
      business_name: 'NEW BUILDERS LLC',
      dba: 'NEW BUILDERS LLC',
      person_name: 'NEW, OWNER',
      city: 'TAMPA',
      zip: '33601',
      event_date: '2026-12-15',
      scores: { key_person: 40, buy_sell: 30 },
    });
    expect(candidates[0].evidence_text).toContain('CBC099001');
    expect(candidates[0].evidence_text).toContain('2026-12-15');
  });

  it('finds a long-tenure business in a target ZIP code and skips rows outside the area, inactive or old-format', () => {
    const rows = [
      row({ 2: 'WALTERS, DENNIS D', 3: 'BUILDING CONCEPTS OF TAMPA BAY, LLC', 10: '33617', 15: '01/04/1980', 20: 'CBC006231' }),
      // Outside both city and ZIP.
      row({ 2: 'OTHER, OWNER', 3: 'MIAMI BUILDERS LLC', 8: 'MIAMI', 10: '33101', 15: '01/04/1980', 20: 'CBC006999' }),
      // Inactive secondary status is skipped when active_only is on.
      row({ 2: 'OLD, OWNER', 3: 'INACTIVE BUILDERS LLC', 14: 'I', 15: '01/04/1980', 20: 'CBC006998' }),
      // Suspended primary status is skipped.
      row({ 2: 'SUSP, OWNER', 3: 'SUSPENDED BUILDERS LLC', 13: 'S', 15: '01/04/1980', 20: 'CBC006997' }),
      // Blank original date cannot be scored.
      row({ 2: 'BLANK, OWNER', 3: 'NO DATE BUILDERS LLC', 15: '', 20: 'CBC006996' }),
      // Individual licensee with no DBA: not a long-tenure business signal.
      row({ 2: 'INDIVIDUAL, OWNER', 3: '', 15: '01/04/1980', 20: 'CBC006995' }),
    ];
    const { candidates } = worker.buildCandidates(rows, config, NOW);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'license_long_tenure',
      external_id: 'CBC006231',
      business_name: 'BUILDING CONCEPTS OF TAMPA BAY, LLC',
      city: 'TAMPA',
      zip: '33617',
      original_date: '1980-01-04',
      scores: { buy_sell: 55, key_person: 40 },
    });
    expect(candidates[0].evidence_text).toContain('1980-01-04');
  });

  it('applies the new-license window, occupation filter and disabled toggles', () => {
    const oldNew = row({ 3: 'OLD LICENSE LLC', 15: '10/01/2026', 20: 'CBC099002' }); // 92 days old
    const freshCac = row({ 1: 'CAC', 3: 'COOL AIR LLC', 15: '12/20/2026', 20: 'CAC099003' });
    // Default 60-day window: the 92-day license is not "new".
    expect(worker.buildCandidates([oldNew, freshCac], config, NOW).candidates.map((c) => c.external_id)).toEqual(['CAC099003']);
    // Tighter window excludes the 12-day license too.
    expect(worker.buildCandidates([freshCac], { ...config, new_license_days: 5 }, NOW).candidates).toEqual([]);
    // Occupation filter keeps only CBC.
    expect(worker.buildCandidates([oldNew, freshCac], { ...config, occupation_codes: ['CBC'], new_license_days: 100 }, NOW).candidates.map((c) => c.external_id)).toEqual(['CBC099002']);
    // Both toggles off -> no candidates.
    expect(worker.buildCandidates([oldNew, freshCac], { ...config, include_new_license: false, include_long_tenure: false }, NOW).candidates).toEqual([]);
  });

  it('returns nothing when no city or ZIP filter is set', () => {
    const rows = [row({ 3: 'SOME BUILDERS LLC', 15: '12/15/2026', 20: 'CBC099001' })];
    expect(worker.buildCandidates(rows, { cities: [], zips: [] }, NOW)).toEqual({ scanned: 1, candidates: [] });
    // City match ignores case and extra spaces.
    expect(worker.buildCandidates(rows, { cities: [' tampa '], zips: [] }, NOW).candidates).toHaveLength(1);
  });

  it('caps a run at 200 candidates, newest new licenses first', () => {
    const rows: string[][] = [];
    for (let i = 0; i < 240; i += 1) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      rows.push(row({ 2: `OWNER ${i}`, 3: `BUILDERS ${String(i).padStart(3, '0')} LLC`, 15: `12/${day}/2026`, 20: `CBC1${String(i).padStart(5, '0')}` }));
    }
    const { candidates } = worker.buildCandidates(rows, config, NOW);
    expect(candidates).toHaveLength(200);
    expect(candidates[0].type).toBe('license_new');
    expect(candidates.every((c) => c.source_url === '')).toBe(true);
  });
});

describe('Washington L&I candidate detection', () => {
  const header = ['businessname', 'contractorlicensenumber', 'contractorlicensetypecode', 'contractorlicensetypecodedesc', 'address1', 'address2', 'city', 'state', 'zip', 'phonenumber', 'licenseeffectivedate', 'licenseexpirationdate', 'businesstypecode', 'businesstypecodedesc', 'specialtycode1', 'specialtycode1desc', 'specialtycode2', 'specialtycode2desc', 'ubi', 'primaryprincipalname', 'statuscode', 'contractorlicensestatus', 'contractorlicensesuspenddate'];
  const waRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(23).fill('');
    r[0] = 'ACME BUILDERS LLC'; r[1] = 'ACMEBB123AB'; r[2] = 'CC'; r[3] = 'CONSTRUCTION CONTRACTOR';
    r[4] = '1 MAIN ST'; r[6] = 'SPOKANE'; r[7] = 'WA'; r[8] = '99202'; r[9] = '5095550100';
    r[10] = '12/10/2026'; r[11] = '12/10/2028'; r[19] = 'DOE, JANE'; r[20] = 'A'; r[21] = 'ACTIVE';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['SPOKANE'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds a new active Washington license and skips out-of-area, inactive and non-WA rows', () => {
    const rows = [
      header,
      waRow({ 0: 'NEW SPOKANE BUILDERS LLC', 1: 'NEWWA001' }),
      waRow({ 0: 'EXPIRED BUILDERS LLC', 1: 'OLDWA001', 21: 'EXPIRED' }),
      waRow({ 0: 'PORTLAND BUILDERS LLC', 1: 'ORWA001', 6: 'PORTLAND', 7: 'OR', 8: '97201' }),
      waRow({ 0: 'OLD SPOKANE BUILDERS LLC', 1: 'OLDLONG001', 10: '05/01/1990' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'wa_lni_construction');
    expect(scanned).toBe(4);
    expect(candidates.map((c) => c.external_id).sort()).toEqual(['NEWWA001', 'OLDLONG001']);
    const fresh = candidates.find((c) => c.external_id === 'NEWWA001')!;
    expect(fresh).toMatchObject({
      type: 'license_new',
      business_name: 'NEW SPOKANE BUILDERS LLC',
      city: 'SPOKANE',
      state: 'WA',
      zip: '99202',
      occupation_code: 'CC',
      person_name: 'DOE, JANE',
      original_date: '2026-12-10',
    });
    expect(fresh.evidence_text).toContain('Washington L&I contractor license NEWWA001');
    const old = candidates.find((c) => c.external_id === 'OLDLONG001')!;
    expect(old).toMatchObject({ type: 'license_long_tenure', original_date: '1990-05-01' });
    expect(old.evidence_text).toContain('licensed since 1990-05-01');
  });

  it('applies the WA license type filter and returns nothing without an area', () => {
    const rows = [header, waRow({ 1: 'ECWA001', 2: 'EC', 3: 'ELECTRICAL CONTRACTOR' }), waRow({ 1: 'CCWA001' })];
    const filtered = worker.buildCandidates(rows, { ...config, occupation_codes: ['EC'] }, NOW, 'wa_lni_construction');
    expect(filtered.candidates.map((c) => c.external_id)).toEqual(['ECWA001']);
    expect(worker.buildCandidates(rows, { cities: [], zips: [] }, NOW, 'wa_lni_construction').candidates).toEqual([]);
  });
});

describe('Oregon CCB candidate detection', () => {
  const header = ['license_number', 'license_type', 'related_key', 'related_type', 'county_code', 'county_name', 'lic_exp_date', 'orig_regis_date', 'bond_company', 'bond_amount', 'bond_exp_date', 'ins_company', 'ins_amount', 'ins_exp_date', 'full_name', 'address', 'city', 'state', 'zip_code', 'phone_number', 'fax_number', 'rmi_name', 'exempt_text', 'endorsement_text'];
  const orRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(24).fill('');
    r[0] = '100215'; r[1] = 'RGC'; r[6] = '02/06/2028'; r[7] = '06/20/1994'; r[14] = 'BRUCE HUIE';
    r[15] = '1 MAIN ST'; r[16] = 'BROOKINGS'; r[17] = 'OR'; r[18] = '97415'; r[21] = 'BRUCE HUIE'; r[23] = 'Residential General Contractor';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['BROOKINGS'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds new and long-tenure Oregon licenses and skips out-of-area, out-of-state and blank-date rows', () => {
    const rows = [
      header,
      orRow(),
      orRow({ 0: '100301', 14: 'NEW OREGON BUILDERS LLC', 7: '12/10/2026' }),
      orRow({ 0: '100302', 14: 'OUT OF STATE BUILDERS LLC', 16: 'PORTLAND', 17: 'WA', 18: '98660' }),
      orRow({ 0: '100303', 14: 'ELSEWHERE BUILDERS LLC', 16: 'EUGENE', 18: '97401' }),
      orRow({ 0: '100304', 14: 'NO DATE BUILDERS LLC', 7: '' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'or_ccb_construction');
    expect(scanned).toBe(5);
    expect(candidates.map((c) => c.external_id).sort()).toEqual(['100215', '100301']);
    const fresh = candidates.find((c) => c.external_id === '100301')!;
    expect(fresh).toMatchObject({
      type: 'license_new',
      business_name: 'NEW OREGON BUILDERS LLC',
      city: 'BROOKINGS',
      state: 'OR',
      zip: '97415',
      occupation_code: 'RGC',
      original_date: '2026-12-10',
    });
    expect(fresh.evidence_text).toContain('Oregon CCB contractor license 100301');
    const old = candidates.find((c) => c.external_id === '100215')!;
    expect(old).toMatchObject({
      type: 'license_long_tenure',
      business_name: 'BRUCE HUIE',
      person_name: 'BRUCE HUIE',
      original_date: '1994-06-20',
    });
    expect(old.evidence_text).toContain('licensed since 1994-06-20');
  });

  it('applies the Oregon license type filter and returns nothing without an area', () => {
    const rows = [header, orRow({ 0: '100401', 1: 'CSC2', 14: 'APEX SYSTEMS INC', 7: '06/21/1994' }), orRow({ 0: '100402', 1: 'RGC' })];
    const filtered = worker.buildCandidates(rows, { ...config, occupation_codes: ['CSC2'] }, NOW, 'or_ccb_construction');
    expect(filtered.candidates.map((c) => c.external_id)).toEqual(['100401']);
    expect(worker.buildCandidates(rows, { cities: [], zips: [] }, NOW, 'or_ccb_construction').candidates).toEqual([]);
  });
});

describe('Virginia DPOR candidate detection', () => {
  const header = ['BOARD', 'OCCUPATION', 'CERTIFICATE #', 'INDIVIDUAL NAME', 'BUSINESS NAME', 'FIRST LINE ADDRESS', 'SECOND LINE ADDRESS', 'P O BOX #', 'CITY', 'STATE', 'FIVE DIGIT ZIP CODE', 'ZIP CODE EXTENSION', 'PROVINCE', 'COUNTRY', 'POSTAL CODE', 'EXPIRATION DATE', 'CERTIFICATION DATE', 'LICENSE RANK', 'LICENSE SPECIALTY', 'EMAILADDRESS'];
  const vaRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(20).fill('');
    r[0] = '27'; r[1] = '05'; r[2] = '082040'; r[4] = 'CORNERSTONE BUILDERS LLC'; r[5] = '10 MAIN ST';
    r[8] = 'RICHMOND'; r[9] = 'VA'; r[10] = '23219'; r[11] = '0000'; r[15] = '12/31/2028'; r[16] = '12/20/2026'; r[17] = 'A'; r[18] = 'CBC'; r[19] = 'office@cornerstone.test';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['RICHMOND'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds new and long-tenure Virginia contractors and skips other states, expired and out-of-area rows', () => {
    const rows = [
      header,
      vaRow(),
      vaRow({ 2: '000028', 4: 'MARK W BRYANT', 15: '02/28/2027', 16: '02/06/1991', 17: 'B', 18: 'HVA' }),
      vaRow({ 2: '175352', 4: 'WOOD GROUP USA INC', 8: 'HOUSTON', 9: 'TX', 10: '77084' }),
      vaRow({ 2: '999999', 4: 'EXPIRED BUILDERS LLC', 15: '12/31/2026' }),
      vaRow({ 2: '999998', 4: 'RICHMOND OLD BUT EXPIRED', 15: '12/31/2026', 16: '02/06/1991' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'va_dpor_construction');
    expect(scanned).toBe(5);
    expect(candidates.map((c) => c.license_number).sort()).toEqual(['000028', '082040']);
    const fresh = candidates.find((c) => c.license_number === '082040')!;
    expect(fresh).toMatchObject({
      type: 'license_new',
      business_name: 'CORNERSTONE BUILDERS LLC',
      city: 'RICHMOND',
      state: 'VA',
      zip: '23219',
      occupation_code: 'A',
      original_date: '2026-12-20',
      email: 'office@cornerstone.test',
    });
    expect(fresh.evidence_text).toContain('Virginia DPOR contractor license 082040');
    const old = candidates.find((c) => c.license_number === '000028')!;
    expect(old).toMatchObject({ type: 'license_long_tenure', original_date: '1991-02-06' });
    expect(old.evidence_text).toContain('certified since 1991-02-06');
  });
});

describe('Texas TDLR candidate detection', () => {
  const header = ['LICENSE TYPE', 'LICENSE NUMBER', 'LICENSE EXPIRATION DATE', 'COUNTY', 'NAME', 'MAILING ADDRESS LINE1', 'MAILING ADDRESS LINE2', 'MAILING ADDRESS CITY, STATE ZIP', 'PHONE NUMBER', 'BUSINESS NAME', 'BUSINESS ADDRESS-LINE1', 'BUSINESS ADDRESS-LINE2', 'BUSINESS CITY, STATE ZIP', 'BUSINESS COUNTY CODE', 'BUSINESS COUNTY', 'BUSINESS ZIP', 'BUSINESS PHONE', 'LICENSE SUBTYPE', 'CONTINUING EDUCATION FLAG', 'Same Address or not', 'Business Address that mentions BOX', 'Mailing address that mentions BOX', 'Phone-same or not'];
  const txRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(23).fill('');
    r[0] = 'Electrical Contractor'; r[1] = '500'; r[2] = '05/12/2028'; r[3] = 'HARRIS'; r[4] = 'DOE, JANE';
    r[9] = 'LONE STAR ELECTRIC LLC'; r[10] = '10 MAIN ST'; r[12] = 'HOUSTON TX 77031-2516'; r[14] = 'HARRIS'; r[15] = '77031';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['HOUSTON'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds Texas contractors by city or ZIP and marks them first-seen with no invented date', () => {
    const rows = [
      header,
      txRow(),
      txRow({ 1: '501', 9: 'DALLAS ELECTRIC LLC', 12: 'DALLAS TX 75201', 15: '75201' }),
      txRow({ 1: '502', 9: 'HOUSTON EXPIRED LLC', 2: '01/01/2026' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'tx_tdlr_construction');
    expect(scanned).toBe(3);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'license_new',
      first_seen: true,
      external_id: 'Electrical Contractor:500',
      business_name: 'LONE STAR ELECTRIC LLC',
      city: 'HOUSTON',
      state: 'TX',
      zip: '77031',
      occupation_code: 'EC',
      original_date: null,
      event_date: '2027-01-01',
    });
    expect(candidates[0].evidence_text).toContain('first seen in the TDLR file on 2027-01-01');
    expect(worker.buildCandidates(rows, { ...config, include_new_license: false }, NOW, 'tx_tdlr_construction').candidates).toEqual([]);
  });

  it('returns every Texas license id for the baseline, including cities not in the filter yet', () => {
    const rows = [
      header,
      txRow({ 1: '500', 16: '7135622862' }),
      txRow({ 1: '501', 9: 'DALLAS ELECTRIC LLC', 12: 'DALLAS TX 75201', 15: '75201' }),
    ];
    const built = worker.buildCandidates(rows, config, NOW, 'tx_tdlr_construction') as { candidates: Record<string, any>[]; seen_ids?: string[] };
    expect(built.candidates).toHaveLength(1);
    expect(built.candidates[0].phone).toBe('7135622862');
    expect(built.seen_ids?.sort()).toEqual(['Electrical Contractor:500', 'Electrical Contractor:501']);
  });
});

describe('Ohio OCILB candidate detection', () => {
  const header = ['FormattedCredential', 'Name', 'LastName', 'Type', 'Status', 'State', 'County', 'Effective Date', 'Expiration Date', 'Company', 'Company Address', 'Company Address 2', 'Company City', 'Company State', 'Company Zip', 'Company Phone', 'Company Fax', 'Company Email', ''];
  const ohRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(19).fill('');
    r[0] = 'EL.10577'; r[1] = 'KAROLY FABIAN'; r[2] = 'FABIAN'; r[3] = 'EL'; r[4] = 'ACTIVE'; r[5] = 'OH'; r[6] = 'Medina';
    r[7] = '01/01/2027'; r[8] = '12/31/2027'; r[9] = 'FABIAN ELECTRIC'; r[10] = '2140 BELLUS RD'; r[12] = 'HINCKLEY'; r[13] = 'OH'; r[14] = '44233';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['HINCKLEY'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds active Ohio contractors and marks them first-seen using the term date only', () => {
    const rows = [
      header,
      ohRow(),
      ohRow({ 0: 'PL.20001', 3: 'PL', 9: 'CLEVELAND PLUMBING LLC', 12: 'CLEVELAND', 14: '44113' }),
      ohRow({ 0: 'EL.99999', 4: 'EXPIRED', 9: 'EXPIRED ELECTRIC LLC' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'oh_ocilb_construction');
    expect(scanned).toBe(3);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'license_new',
      first_seen: true,
      external_id: 'EL.10577',
      business_name: 'FABIAN ELECTRIC',
      city: 'HINCKLEY',
      state: 'OH',
      zip: '44233',
      occupation_code: 'EL',
      effective_date: '2027-01-01',
      original_date: null,
      event_date: '2027-01-01',
    });
    expect(candidates[0].evidence_text).toContain('first seen in the Ohio eLicense roster on 2027-01-01');
  });

  it('returns every Ohio license id for the baseline and keeps the company phone and email', () => {
    const rows = [
      header,
      ohRow({ 15: '(330) 225-0207', 17: 'OFFICE@FABIANELECTRIC.TEST' }),
      ohRow({ 0: 'PL.20001', 3: 'PL', 9: 'CLEVELAND PLUMBING LLC', 12: 'CLEVELAND', 14: '44113' }),
    ];
    const built = worker.buildCandidates(rows, config, NOW, 'oh_ocilb_construction') as { candidates: Record<string, any>[]; seen_ids?: string[] };
    expect(built.candidates).toHaveLength(1);
    expect(built.candidates[0]).toMatchObject({ phone: '(330) 225-0207', email: 'OFFICE@FABIANELECTRIC.TEST' });
    expect(built.seen_ids?.sort()).toEqual(['EL.10577', 'PL.20001']);
  });
});

describe('California CSLB candidate detection', () => {
  const header = ['LicenseNo', 'LastUpdate', 'BusinessName', 'BUS-NAME-2', 'FullBusinessName', 'MailingAddress', 'City', 'State', 'County', 'ZIPCode', 'country', 'BusinessPhone', 'BusinessType', 'IssueDate', 'ReissueDate', 'ExpirationDate', 'InactivationDate', 'ReactivationDate', 'PendingSuspension', 'PendingClassRemoval', 'PendingClassReplace', 'PrimaryStatus', 'SecondaryStatus', 'Classifications(s)'];
  const caRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(24).fill('');
    r[0] = '1000004'; r[1] = '12/04/2026'; r[2] = 'SOUTH COAST CONSTRUCTION & DEVELOPMENT'; r[5] = '1270 S ALFRED ST';
    r[6] = 'LOS ANGELES'; r[7] = 'CA'; r[8] = 'Los Angeles'; r[9] = '90035'; r[12] = 'Corporation'; r[13] = '12/15/2026';
    r[15] = '04/30/2028'; r[21] = 'CLEAR'; r[23] = 'B';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['LOS ANGELES'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds new and long-tenure California contractors and skips suspended, expired and out-of-area rows', () => {
    const rows = [
      header,
      caRow(),
      caRow({ 0: '1000010', 2: 'OLD BUILDERS INC', 13: '01/10/1995', 15: '01/31/2028', 23: 'C-36' }),
      caRow({ 0: '1000020', 2: 'SUSPENDED BUILDERS INC', 21: 'Work Comp Susp' }),
      caRow({ 0: '1000030', 2: 'EXPIRED BUILDERS INC', 15: '12/31/2026' }),
      caRow({ 0: '1000040', 2: 'SAN DIEGO BUILDERS INC', 6: 'SAN DIEGO', 9: '92101' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'ca_cslb_construction');
    expect(scanned).toBe(5);
    expect(candidates.map((c) => c.license_number).sort()).toEqual(['1000004', '1000010']);
    const fresh = candidates.find((c) => c.license_number === '1000004')!;
    expect(fresh).toMatchObject({
      type: 'license_new',
      business_name: 'SOUTH COAST CONSTRUCTION & DEVELOPMENT',
      city: 'LOS ANGELES',
      state: 'CA',
      zip: '90035',
      occupation_code: 'B',
      original_date: '2026-12-15',
    });
    expect(fresh.evidence_text).toContain('California CSLB contractor license 1000004');
    const old = candidates.find((c) => c.license_number === '1000010')!;
    expect(old).toMatchObject({ type: 'license_long_tenure', original_date: '1995-01-10', occupation_code: 'C-36' });
    expect(old.evidence_text).toContain('licensed since 1995-01-10');
  });
});

describe('SBA 7(a) and 504 loan candidate detection', () => {
  const header = ['AsOfDate', 'Program', 'LocationID', 'BorrName', 'BorrStreet', 'BorrCity', 'BorrState', 'BorrZip', 'BankName', 'GrossApproval', 'SBAGuaranteedApproval', 'ApprovalDate', 'ApprovalFY', 'LoanStatus', 'NaicsCode', 'NaicsDescription'];
  const sbaRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(header.length).fill('');
    r[0] = '2026-09-30'; r[1] = ' 7A'; r[2] = '0026378'; r[3] = 'BAY AREA BUILDERS LLC';
    r[4] = '1 MAIN ST'; r[5] = 'TAMPA'; r[6] = 'FL'; r[7] = '33602'; r[8] = 'Example Bank';
    r[9] = '450000.0'; r[10] = '337500.0'; r[11] = '2026-12-15'; r[12] = '2027'; r[13] = 'EXEMPT'; r[14] = '236115';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['TAMPA'], zips: [], include_new_license: true, new_license_days: 120, loan_min_amount: 0, loan_max_amount: 0 };

  it('finds a new SBA loan in the target city with amount details and scores', () => {
    const rows = [header, sbaRow()];
    const { scanned, candidates } = worker.buildSbaCandidates(rows, config, NOW);
    expect(scanned).toBe(1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'sba_loan',
      business_name: 'BAY AREA BUILDERS LLC',
      city: 'TAMPA',
      state: 'FL',
      loan_amount: 450000,
      loan_program: '7(a)',
      lender_name: 'Example Bank',
      event_date: '2026-12-15',
      scores: { loan_protection: 80, buy_sell: 60 },
    });
    expect(candidates[0].evidence_text).toContain('$450,000');
    expect(candidates[0].evidence_text).toContain('2026-12-15');
  });

  it('skips out-of-area, old, paid, canceled and amount-band rows', () => {
    const rows = [
      header,
      sbaRow({ 3: 'OUTSIDE AREA LLC', 5: 'MIAMI', 7: '33101' }),
      sbaRow({ 3: 'OLD LOAN LLC', 11: '2026-01-01' }),
      sbaRow({ 3: 'PAID LOAN LLC', 13: 'P I F' }),
      sbaRow({ 3: 'CANCELED LOAN LLC', 13: 'CANCLED' }),
      sbaRow({ 3: 'SMALL LOAN LLC', 9: '50000' }),
      sbaRow({ 3: 'MID LOAN LLC', 9: '450000' }),
      sbaRow({ 3: 'BIG LOAN LLC', 9: '9000000' }),
    ];
    expect(worker.buildSbaCandidates(rows, config, NOW).candidates.map((c) => c.business_name)).toEqual(['SMALL LOAN LLC', 'MID LOAN LLC', 'BIG LOAN LLC']);
    expect(worker.buildSbaCandidates(rows, { ...config, loan_min_amount: 400000, loan_max_amount: 500000 }, NOW).candidates.map((c) => c.business_name)).toEqual(['MID LOAN LLC']);
    expect(worker.buildSbaCandidates(rows, { ...config, cities: [], zips: [] }, NOW).candidates).toEqual([]);
  });

  it('resolves the current 7(a) and 504 files from SBA public metadata', async () => {
    const meta = {
      distribution: [
        { data: { title: 'FOIA - 504 (FY2010-Present) as of September 30, 2026', format: 'csv', downloadURL: 'https://data.sba.gov/504.csv' } },
        { data: { title: 'FOIA - 7(a) (FY2020-Present) as of September 30, 2026', format: 'csv', downloadURL: 'https://data.sba.gov/7a.csv' } },
        { data: { title: 'FOIA - 7(a) (FY2010-FY2019)', format: 'csv', downloadURL: 'https://data.sba.gov/old.csv' } },
      ],
    };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(meta), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    await expect(worker.resolveSbaUrls(fetchMock as unknown as typeof fetch)).resolves.toEqual(['https://data.sba.gov/7a.csv', 'https://data.sba.gov/504.csv']);
  });
});

describe('public job board candidate detection', () => {
  it('parses Greenhouse, Ashby and Lever board specs and rejects other hosts', () => {
    expect(worker.parseJobBoardSpec('greenhouse:stripe')).toMatchObject({
      provider: 'greenhouse', token: 'stripe', label: 'Stripe',
      url: 'https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=false',
    });
    expect(worker.parseJobBoardSpec('ashby:openai|OpenAI')).toMatchObject({
      provider: 'ashby', token: 'openai', label: 'OpenAI',
      url: 'https://api.ashbyhq.com/posting-api/job-board/openai',
    });
    expect(worker.parseJobBoardSpec('https://api.lever.co/v0/postings/acme?mode=json')).toMatchObject({
      provider: 'lever', token: 'acme', url: 'https://api.lever.co/v0/postings/acme?mode=json',
    });
    expect(worker.parseJobBoardSpec('https://example.com/jobs')).toBeNull();
    expect(worker.parseJobBoardSpec('greenhouse:')).toBeNull();
  });

  const board = { provider: 'greenhouse', token: 'stripe', label: 'Stripe', url: 'https://boards-api.greenhouse.io/v1/boards/stripe/jobs?content=false' };
  const payload = {
    jobs: [
      { id: 1, title: 'Director of Operations', company_name: 'Acme Builders', location: { name: 'Tampa, FL' }, first_published: '2026-12-20T10:00:00-05:00', absolute_url: 'https://example.test/job/1' },
      { id: 2, title: 'Account Executive', company_name: 'Acme Builders', location: { name: 'Tampa, FL' }, first_published: '2026-12-20T10:00:00-05:00', absolute_url: 'https://example.test/job/2' },
      { id: 3, title: 'Chief Financial Officer', company_name: 'Old Co', location: { name: 'Tampa, FL' }, first_published: '2026-10-01T10:00:00-05:00', absolute_url: 'https://example.test/job/3' },
      { id: 4, title: 'Vice President of Sales', company_name: 'Sales Co', location: { name: 'Tampa, FL' }, first_published: '2026-12-20T10:00:00-05:00', absolute_url: 'https://example.test/job/4' },
      { id: 5, title: 'President', company_name: 'Remote Co', location: { name: 'Remote' }, first_published: '2026-12-20T10:00:00-05:00', absolute_url: 'https://example.test/job/5' },
    ],
  };

  it('finds executive job posts and skips other roles, old posts and outside areas', () => {
    const jobs = worker.decodeAtsBoard(board, payload);
    expect(jobs).toHaveLength(5);
    const config = { cities: ['TAMPA'], zips: [], include_new_license: true, new_license_days: 30, include_long_tenure: false };
    const { candidates } = worker.buildJobPostCandidates(jobs, config, NOW);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'job_post',
      business_name: 'Acme Builders',
      job_title: 'Director of Operations',
      city: 'Tampa',
      state: 'FL',
      event_date: '2026-12-20',
      scores: { key_person: 75, buy_sell: 35 },
      source_url: 'https://example.test/job/1',
    });
    expect(candidates[0].evidence_text).toContain('Greenhouse');
    // With no area filter, both Tampa and Remote executive roles qualify.
    const all = worker.buildJobPostCandidates(jobs, { ...config, cities: [], zips: [] }, NOW);
    expect(all.candidates.map((c) => c.business_name).sort()).toEqual(['Acme Builders', 'Remote Co']);
  });

  it('decodes Ashby jobs and keeps the board label as the company name', () => {
    const ashby = { provider: 'ashby', token: 'openai', label: 'OpenAI', url: 'https://api.ashbyhq.com/posting-api/job-board/openai' };
    const jobs = worker.decodeAtsBoard(ashby, { jobs: [{ id: 'abc', title: 'Chief Operating Officer', location: 'Tampa, FL', publishedAt: '2026-12-21T12:00:00Z', jobUrl: 'https://jobs.ashbyhq.com/openai/abc' }] });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ company: 'OpenAI', posted_date: '2026-12-21', board: 'Ashby', url: 'https://jobs.ashbyhq.com/openai/abc' });
  });
});

function makeZip(name: string, text: string): Buffer {
  const nameBuf = Buffer.from(name);
  const data = Buffer.from(text);
  const compressed = deflateRawSync(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(compressed.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10);
  central.writeUInt32LE(compressed.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const centralOffset = local.length + nameBuf.length + compressed.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12);
  eocd.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, nameBuf, compressed, central, nameBuf, eocd]);
}

function gkgRow(over: { date?: string; domain?: string; url?: string; locations?: string; title?: string } = {}): string {
  const cols = Array(27).fill('');
  cols[1] = over.date ?? '20261230120000';
  cols[3] = over.domain ?? 'news.test';
  cols[4] = over.url ?? 'https://news.test/acme-ceo';
  cols[9] = over.locations ?? '1#Tampa, Florida, United States#US#USFL#27.95#-82.46#TAMPA';
  cols[26] = `<PAGE_TITLE>${over.title ?? 'Acme Builders names Jane Doe as CEO'}</PAGE_TITLE>`;
  return cols.join('\t');
}

describe('GDELT business news candidate detection', () => {
  const config = { cities: ['TAMPA'], zips: [], new_license_days: 14, include_long_tenure: false };

  it('builds official GDELT 2.0 GKG bulk file URLs for the target day window', () => {
    const urls = worker.buildGdeltGkgUrls(config, NOW);
    expect(urls).toHaveLength(14 * 96 + 1);
    expect(urls[0]).toBe('https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/20261218120000.gkg.csv.zip');
    expect(urls[urls.length - 1]).toBe('https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/20270101120000.gkg.csv.zip');
    expect(urls.some((u) => u.includes('api.gdeltproject.org'))).toBe(false);
    expect(worker.buildGdeltGkgUrls({ ...config, new_license_days: 30 }, NOW)).toHaveLength(14 * 96 + 1);
  });

  it('reads the title and extracted locations from GKG rows and filters by city', () => {
    const tsv = [
      gkgRow({ title: 'Acme Builders &amp; Co names Jane Doe as CEO' }),
      gkgRow({ url: 'https://news.test/other', title: 'Other Co acquires Another Co', locations: '1#Orlando, Florida, United States#US#USFL#28.54#-81.38#ORLANDO' }),
      gkgRow({ url: 'https://news.test/no-title', title: '' }),
    ].join('\n');
    const parsed = worker.parseGkgArticles(tsv, config);
    expect(parsed.scanned).toBe(1);
    expect(parsed.articles[0]).toMatchObject({
      url: 'https://news.test/acme-ceo',
      title: 'Acme Builders & Co names Jane Doe as CEO',
      seendate: '20261230T120000Z',
      domain: 'news.test',
      city: 'TAMPA',
    });
    const zip = makeZip('20261230120000.gkg.csv', tsv);
    expect(worker.extractZipFirstFile(zip).toString('utf8')).toBe(tsv);

    const noise = worker.parseGkgArticles(
      [
        gkgRow({ url: 'https://news.test/opens-up', title: 'Yung Miami Opens Up About Her New Album' }),
        gkgRow({ url: 'https://news.test/away', title: 'Acme Builders acquires Other Co', locations: '1#Orlando, Florida, United States#US#USFL#28.54#-81.38#ORLANDO' }),
        gkgRow({ url: 'https://news.test/local-buy', title: 'Acme Builders acquires Other Co', locations: '1#Orlando, Florida, United States#US#USFL#28.54#-81.38#ORLANDO;2#Tampa, Florida, United States#US#USFL#27.95#-82.46#TAMPA' }),
      ].join('\n'),
      config,
    );
    const built = worker.buildNewsCandidates(noise.articles, config, NOW);
    expect(built.candidates.map((c) => c.source_url)).toEqual([]);
  });

  it('decodes executive, acquisition and funding headlines with product scores', () => {
    const exec = worker.decodeNewsArticle({
      url: 'https://news.test/acme-ceo',
      title: 'Tampa-based Acme Builders names Jane Doe as CEO',
      seendate: '20261230T120000Z',
      domain: 'news.test',
    }, config, NOW);
    expect(exec).toMatchObject({
      type: 'news_event',
      business_name: 'Acme Builders',
      news_kind: 'new_executive',
      city: 'Tampa',
      event_date: '2026-12-30',
      scores: { key_person: 75, buy_sell: 35 },
      source_url: 'https://news.test/acme-ceo',
    });
    expect(exec?.evidence_text).toContain('News headline');

    const deal = worker.decodeNewsArticle({
      url: 'https://news.test/beta-deal',
      title: 'Beta Roofing acquires Gamma Solar',
      seendate: '20261229T090000Z',
      domain: 'news.test',
    }, config, NOW);
    expect(deal).toMatchObject({ business_name: 'Beta Roofing', news_kind: 'merger_acquisition', scores: { buy_sell: 70, key_person: 45 } });

    const funding = worker.decodeNewsArticle({
      url: 'https://news.test/funding',
      title: 'Delta HVAC raises $5 million in growth funding',
      seendate: '20261228T090000Z',
      domain: 'news.test',
    }, config, NOW);
    expect(funding).toMatchObject({ business_name: 'Delta HVAC', news_kind: 'funding', scores: { buy_sell: 55, key_person: 50 } });
  });

  it('keeps one candidate when many outlets publish the same headline for the same business', () => {
    const articles = [
      { url: 'https://a.test/acme', title: 'Acme Builders names Jane Doe as CEO', seendate: '20261230T120000Z', domain: 'a.test' },
      { url: 'https://b.test/acme', title: 'Acme Builders names Jane Doe as CEO', seendate: '20261230T130000Z', domain: 'b.test' },
      { url: 'https://c.test/acme', title: 'Acme Builders  names   Jane Doe as CEO!', seendate: '20261230T110000Z', domain: 'c.test' },
      { url: 'https://d.test/acme-funding', title: 'Acme Builders raises $5 million in growth funding', seendate: '20261230T120000Z', domain: 'd.test' },
      { url: 'https://e.test/beta', title: 'Beta Roofing names Jane Doe as CEO', seendate: '20261230T120000Z', domain: 'e.test' },
    ];
    const built = worker.buildNewsCandidates(articles, config, NOW);
    expect(built.scanned).toBe(5);
    expect(built.candidates.map((c) => c.source_url)).toEqual([
      'https://a.test/acme',
      'https://d.test/acme-funding',
      'https://e.test/beta',
    ]);
  });

  it('skips restaurant, bar and food-opening stories but keeps other openings', () => {
    const rows = [
      { url: 'https://news.test/bar', title: 'Massive Western-inspired bar with a mechanical bull opens in Miami', seendate: '20261230T120000Z' },
      { url: 'https://news.test/oyster', title: 'Popular Miami oyster pop-up opens permanent Coconut Grove spot', seendate: '20261230T120000Z' },
      { url: 'https://news.test/market', title: 'Beloved Key Biscayne gourmet market to open sprawling new Miami store', seendate: '20261230T120000Z' },
      { url: 'https://news.test/yogurt', title: 'Viral frozen yogurt chain opens new Miami location in Coconut Grove', seendate: '20261230T120000Z' },
      { url: 'https://news.test/chefs', title: 'Michelin-recognized Miami chefs to open new restaurant in Little River', seendate: '20261230T120000Z' },
      { url: 'https://news.test/office', title: 'Tampa Builders opens new office in Miami', seendate: '20261230T120000Z' },
    ];
    const built = worker.buildNewsCandidates(rows, config, NOW);
    expect(built.scanned).toBe(6);
    expect(built.candidates.map((c) => c.source_url)).toEqual(['https://news.test/office']);
  });

  it('skips unrelated, old and missing-field news rows', () => {
    const rows = [
      { url: 'https://news.test/a', title: 'Tampa weather stays warm this week', seendate: '20261230T120000Z' },
      { url: 'https://news.test/b', title: 'Old Co names new CEO', seendate: '20261101T120000Z' },
      { url: '', title: 'No URL Co acquires Other Co', seendate: '20261230T120000Z' },
      { url: 'https://news.test/c', title: 'Tampa company names new CEO', seendate: '20261230T120000Z' },
    ];
    expect(worker.buildNewsCandidates(rows, config, NOW).candidates).toEqual([]);
  });
});

describe('signal worker runJob', () => {
  it('downloads the public file and returns a done payload with the proof URL filled in', async () => {
    const csv = '"06","CBC","DOE, JANE","NEW BUILDERS LLC","","1 MAIN ST","","","TAMPA","FL","33601","52","0000001","C","A","12/15/2026","12/15/2026","08/31/2028","","","CBC099001",""\r\n';
    const fetchMock = vi.fn(async () => new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv' } }));
    const result = await worker.runJob(
      {
        run_id: 'r1',
        source_key: 'fl_dbpr_construction',
        dataset_url: 'https://example.test/construction.csv',
        config: { cities: ['TAMPA'], include_new_license: true, new_license_days: 60, include_long_tenure: false },
      },
      fetchMock as unknown as typeof fetch,
      NOW,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('done');
    expect(result.rows_scanned).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      type: 'license_new',
      business_name: 'NEW BUILDERS LLC',
      source_url: 'https://example.test/construction.csv',
    });
  });

  it('streams SBA CSV files and returns new loan candidates with proof URLs', async () => {
    const meta = {
      distribution: [
        { data: { title: 'FOIA - 504 (FY2010-Present) as of September 30, 2026', format: 'csv', downloadURL: 'https://data.sba.gov/504.csv' } },
        { data: { title: 'FOIA - 7(a) (FY2020-Present) as of September 30, 2026', format: 'csv', downloadURL: 'https://data.sba.gov/7a.csv' } },
      ],
    };
    const header = 'AsOfDate,Program,LocationID,BorrName,BorrStreet,BorrCity,BorrState,BorrZip,BankName,GrossApproval,SBAGuaranteedApproval,ApprovalDate,ApprovalFY,LoanStatus,NaicsCode,NaicsDescription';
    const csv7a = `${header}\r\n2026-09-30, 7A,0026378,"BAY, BUILDERS LLC",1 MAIN ST,TAMPA,FL,33602,Example Bank,450000.0,337500.0,2026-12-15,2027,EXEMPT,236115,Construction\r\n2026-09-30, 7A,0026379,OUTSIDE LLC,2 MAIN ST,MIAMI,FL,33101,Example Bank,100000.0,75000.0,2026-12-15,2027,EXEMPT,236115,Construction\r\n`;
    const csv504 = `${header}\r\n2026-09-30, 504,0030001,BAY 504 LLC,3 MAIN ST,TAMPA,FL,33602,Example CDC,900000.0,900000.0,2026-11-01,2027,EXEMPT,236115,Construction\r\n`;
    const fetchMock = vi.fn(async (url: string | URL) => {
      const u = String(url);
      if (u.includes('api/1/metastore')) return new Response(JSON.stringify(meta), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (u.endsWith('/7a.csv')) return new Response(csv7a, { status: 200, headers: { 'Content-Type': 'text/csv' } });
      if (u.endsWith('/504.csv')) return new Response(csv504, { status: 200, headers: { 'Content-Type': 'text/csv' } });
      return new Response('no', { status: 404 });
    });
    const result = await worker.runJob(
      {
        run_id: 'r3',
        source_key: 'sba_7a_504_loans',
        dataset_url: 'https://data.sba.gov/dataset/7a-504-foia',
        config: { cities: ['TAMPA'], include_new_license: true, new_license_days: 120 },
      },
      fetchMock as unknown as typeof fetch,
      NOW,
    );
    expect(result.status).toBe('done');
    expect(result.rows_scanned).toBe(3);
    expect(result.candidates).toHaveLength(2);
    expect(result.candidates.map((c) => c.business_name)).toEqual(['BAY, BUILDERS LLC', 'BAY 504 LLC']);
    expect(result.candidates[0]).toMatchObject({ type: 'sba_loan', loan_amount: 450000, source_url: 'https://data.sba.gov/7a.csv' });
    expect(result.candidates[1]).toMatchObject({ type: 'sba_loan', loan_program: '504', loan_amount: 900000, source_url: 'https://data.sba.gov/504.csv' });
  });

  it('downloads a public job board and returns executive job-post candidates', async () => {
    const payload = { jobs: [{ id: 1, title: 'General Manager', company_name: 'Acme Builders', location: { name: 'Tampa, FL' }, first_published: '2026-12-20T10:00:00-05:00', absolute_url: 'https://example.test/job/1' }] };
    const fetchMock = vi.fn(async () => new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    const result = await worker.runJob(
      { run_id: 'r4', source_key: 'public_job_boards', dataset_url: 'https://boards-api.greenhouse.io/v1/boards/', config: { job_boards: ['greenhouse:acme|Acme Builders'], include_new_license: true, new_license_days: 30 } },
      fetchMock as unknown as typeof fetch,
      NOW,
    );
    expect(result.status).toBe('done');
    expect(result.rows_scanned).toBe(1);
    expect(result.candidates[0]).toMatchObject({ type: 'job_post', business_name: 'Acme Builders', job_title: 'General Manager', scores: { key_person: 75, buy_sell: 35 } });
  });

  it('downloads GDELT GKG archive files and returns news candidates', async () => {
    const zip = makeZip('20270101120000.gkg.csv', gkgRow({ date: '20270101120000' }));
    const fetchMock = vi.fn(async (url: string | URL) => {
      if (String(url).endsWith('/20270101120000.gkg.csv.zip')) {
        return new Response(new Uint8Array(zip), { status: 200, headers: { 'Content-Type': 'application/zip' } });
      }
      return new Response('missing', { status: 404 });
    });
    const result = await worker.runJob(
      { run_id: 'r5', source_key: 'gdelt_business_news', dataset_url: 'https://data.gdeltproject.org/gdeltv2/lastupdate.txt', config: { cities: ['TAMPA'], new_license_days: 1, include_long_tenure: false } },
      fetchMock as unknown as typeof fetch,
      NOW,
    );
    expect(result.status).toBe('done');
    expect(result.rows_scanned).toBe(1);
    expect(result.candidates[0]).toMatchObject({ type: 'news_event', business_name: 'Acme Builders', city: 'Tampa', news_kind: 'new_executive' });
    expect(fetchMock.mock.calls.every(([url]) => String(url).startsWith('https://storage.googleapis.com/data.gdeltproject.org/gdeltv2/'))).toBe(true);
  });

  it('throws when the download fails', async () => {
    const fetchMock = vi.fn(async () => new Response('no', { status: 503 }));
    await expect(
      worker.runJob(
        { run_id: 'r2', source_key: 'fl_dbpr_construction', dataset_url: 'https://example.test/x.csv', config: { cities: ['TAMPA'] } },
        fetchMock as unknown as typeof fetch,
        NOW,
      ),
    ).rejects.toThrow('Download failed with HTTP 503');
  });
});
