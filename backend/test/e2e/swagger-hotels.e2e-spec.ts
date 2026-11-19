import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parseCsv } from '../../src/seed/seed.service';
import { Harness, createHarness, newAgent } from './harness';

interface OpenApiDoc {
  paths: Record<string, Record<string, { summary?: string; tags?: string[] }>>;
  tags?: Array<{ name: string }>;
}

/**
 * The Swagger audit for lane P5 (PLAN.md 11 risk 6): the backend is graded through
 * Swagger UI, so each hotel route in docs/api/endpoints.csv must be documented with its
 * requirement ID in the summary and a declared tag.
 */
describe('Swagger audit (P5 hotels catalog)', () => {
  let harness: Harness;
  let document: OpenApiDoc;

  const csvRows = parseCsv(
    readFileSync(resolve(__dirname, '..', '..', '..', 'docs', 'api', 'endpoints.csv'), 'utf8'),
  );
  const p5Mandatory = csvRows.filter(
    (row) =>
      row.owner === 'P5' &&
      (row.class === 'section8-mandatory' || row.class === 'added-mandatory'),
  );
  const toOpenApi = (path: string) => path.replace(/:([A-Za-z]+)/g, '{$1}');

  beforeAll(async () => {
    harness = await createHarness();
    document = (await newAgent(harness).get('/api/docs-json').expect(200)).body as OpenApiDoc;
  });
  afterAll(async () => {
    await harness?.close();
  });

  it('the contract table lists the 10 mandatory hotel routes the plan assigns to P5', () => {
    expect(p5Mandatory).toHaveLength(10);
  });

  it.each(p5Mandatory.map((row) => [`${row.method} ${row.path}`, row] as const))(
    '%s is documented with its requirement ID and a declared tag',
    (_label, row) => {
      const operation = document.paths[toOpenApi(row.path)]?.[row.method.toLowerCase()];
      expect(operation).toBeDefined();

      const ids = row.requirements.split(',').map((id) => id.trim());
      expect(ids.some((id) => operation?.summary?.includes(id))).toBe(true);

      const declared = new Set((document.tags ?? []).map((tag) => tag.name));
      expect(operation?.tags).toEqual(['Hotels']);
      expect(declared.has('Hotels')).toBe(true);
    },
  );

  it('documents no hotel route that is missing from the contract table, except those owned by other lanes', () => {
    const contract = new Set(
      csvRows.map((row) => `${row.method} ${toOpenApi(row.path)}`),
    );
    const documented = Object.entries(document.paths)
      .filter(([path]) => /^\/api\/hotels(\/|$)/.test(path))
      .flatMap(([path, ops]) => Object.keys(ops).map((method) => `${method.toUpperCase()} ${path}`));

    expect(documented.length).toBeGreaterThanOrEqual(10);
    expect(documented.filter((route) => !contract.has(route))).toEqual([]);
  });
});
