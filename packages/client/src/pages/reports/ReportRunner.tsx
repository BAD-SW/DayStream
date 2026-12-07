import { todayIn } from '../../utils/zonedTime';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import type { ReportRunResult, ReportExportFormat, ReportColumn } from '@daystream/shared';
import { Button } from '../../design-system/components/actions/Button';
import { Table } from '../../design-system/components/data/Table';
import { applyTableFilters } from '../../design-system/components/data/Table';
import type { TableFilters } from '../../design-system/components/data/Table';
import { useContextManager } from '../../context/ContextManager';
import * as reportsApi from '../../api/reports';
import { REPORT_CATALOG, reportModule } from './reportCatalog';
import { useModules } from '../../context/ModulesContext';
import { formatReportValue, columnAlign, isNumericType } from './reportFormat';
import { formatDay, formatNumber } from '../../utils/format';
import { DateInput } from '../../design-system/components/forms/DateInput';

function findCatalogEntry(reportId: string) {
  for (const category of REPORT_CATALOG) {
    const entry = category.reports.find((r) => r.id === reportId);
    if (entry) return entry;
  }
  return null;
}

/** Build design-system Table columns from a report column set, with fixed-layout
 *  proportional widths and per-type value formatting. Shared by the single-table
 *  view and each section of a multi-section report. */
function buildTableColumns(cols: ReportColumn[], currency: string) {
  const weightFor = (col: ReportColumn) => {
    if (col.type === 'currency' || col.type === 'number' || col.type === 'percent') return 1;
    if (col.type === 'date') return 1;
    return 2; // text columns get more room
  };
  const totalWeight = cols.reduce((sum, c) => sum + weightFor(c), 0) || 1;
  return cols.map((col) => ({
    key: col.key,
    header: col.header,
    sortable: true,
    width: col.width || `${((weightFor(col) / totalWeight) * 100).toFixed(2)}%`,
    align: columnAlign(col),
    // Headers may wrap: with the sort and filter icons a long header no longer fits one line. The icons
    // stay beside the label (the label wraps instead), so every header in the row lines up.
    // Top-aligned (owner, 19 Nov 2026): one- and two-line headers line up along the top.
    headerStyle: { whiteSpace: 'normal' as const, verticalAlign: 'top' as const },
    headerIconsBeside: true,
    // Column filter beside the sort icon (David, 2026-11-02): dates get the calendar, the rest a value list.
    filter: (col.filterable === false ? false : col.type === 'date' ? 'date' : 'values') as 'date' | 'values' | false,
    filterLabel: (v: string) => (v === '' ? '' : String(formatReportValue(col.type === 'currency' || col.type === 'number' || col.type === 'percent' ? Number(v) : v, col.type, currency))),
    render: (value: any, row: Record<string, any>) => {
      const formatted = formatReportValue(value, col.type, currency);
      const href = col.link ? linkHref(col.link, row?.[col.link.idKey]) : null;
      return (
        <span style={{ display: 'block', textAlign: columnAlign(col) }}>
          {href ? (
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              style={styles.cellLink}
              onClick={(e) => e.stopPropagation()}
            >
              {formatted}
            </a>
          ) : (
            formatted
          )}
        </span>
      );
    },
  }));
}

/** Map a column link descriptor + row id to a detail-page href, or null when
 *  there's no id (so the cell renders as plain text rather than a dead link). */
function linkHref(link: { to: 'customer' | 'order' | 'product'; idKey: string }, id: unknown): string | null {
  if (id == null || id === '') return null;
  const encoded = encodeURIComponent(String(id));
  switch (link.to) {
    case 'customer': return `/customers/${encoded}`;
    case 'order': return `/receipt/${encoded}`;
    case 'product': return `/offers/merchandise/${encoded}`;
    default: return null;
  }
}

/** Build a footer-cells row (label in first cell, totals in totaled columns). */
function buildFooterCellsFor(cols: ReportColumn[], totals: Record<string, number>, currency: string, label: string) {
  return cols.map((col, idx) => ({
    align: columnAlign(col),
    content:
      idx === 0
        ? label
        : col.total && totals[col.key] != null
          ? formatReportValue(totals[col.key], col.type, currency)
          : '',
  }));
}

function isoFirstOfMonth(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
}

/** Today where the business is (not UTC's day). */
function isoToday(): string {
  return todayIn();
}

/** Today in the browser's time zone (yyyy-mm-dd). */
function localToday(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function ReportRunner() {
  const { t } = useTranslation('reports');
  const { reportId = '' } = useParams();
  const navigate = useNavigate();
  const { activeContext } = useContextManager();
  const businessId = activeContext.businessId;

  // A report of a module the business does not use is not run by its address (spec 51, gap 20).
  const { isOn } = useModules();
  const owner = reportModule(reportId);
  const entry = owner && !isOn(owner) ? undefined : findCatalogEntry(reportId);

  const [fromDate, setFromDate] = useState<string>(isoFirstOfMonth());
  // A report 'as of' one date (catalog asOf) shows one date, today by default (the local day), and
  // runs with From = To = that date.
  const asOf = !!entry?.asOf;
  const [toDate, setToDate] = useState<string>(asOf ? localToday() : isoToday());
  const [result, setResult] = useState<ReportRunResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [exporting, setExporting] = useState<ReportExportFormat | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [filters, setFilters] = useState<TableFilters>({});
  const [groupBy, setGroupBy] = useState<string[]>([]);

  const startDate = asOf ? toDate : fromDate;
  const rangeInvalid = !startDate || !toDate || startDate > toDate;

  // A report with a fixed grouping offers no Group by options; hidden columns are not shown.
  const fixedGroupBy = result?.groupBy?.length ? result.groupBy : null;
  const groupableColumns = fixedGroupBy ? [] : result?.columns.filter((c) => c.groupable && !c.hidden) ?? [];
  const effectiveGroupBy = fixedGroupBy ?? groupBy;
  const shownColumns = useMemo(() => result?.columns.filter((c) => !c.hidden) ?? [], [result]);

  function toggleGroupBy(key: string) {
    setGroupBy((g) => (g.includes(key) ? g.filter((k) => k !== key) : [...g, key]));
  }

  const handleRun = useCallback(async () => {
    if (!businessId || !reportId || !startDate || !toDate || startDate > toDate) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const data = await reportsApi.runReport(reportId, { start_date: startDate, end_date: toDate });
      setResult(data);
      setFilters({});
      setGroupBy([]);
    } catch {
      setErrorMsg(t('runner.runFailed'));
      setResult(null);
    } finally {
      setLoading(false);
    }
  }, [businessId, reportId, startDate, toDate]);

  // Auto-run: generate the report on open and whenever the date range (or the
  // active business/report) changes. A short debounce coalesces the rapid
  // updates a date picker emits so we issue one request per settled range.
  // The Run button is intentionally omitted — changing a date IS the run.
  const debounceRef = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => {
    if (!businessId || rangeInvalid) return;
    clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => { void handleRun(); }, 300);
    return () => clearTimeout(debounceRef.current);
  }, [businessId, rangeInvalid, handleRun]);

  async function handleExport(format: ReportExportFormat) {
    if (rangeInvalid) return;
    setExporting(format);
    try {
      const blob = await reportsApi.exportRunReport(reportId, format, { start_date: startDate, end_date: toDate });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = asOf ? `${reportId}_as-of_${toDate}.${format}` : `${reportId}_${fromDate}_${toDate}.${format}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      setErrorMsg(t('runner.exportFailed', { format: format.toUpperCase() }));
    } finally {
      setExporting(null);
    }
  }

  // Column filters over the returned rows; totals follow the rows that pass.
  const filteredRows = useMemo(() => {
    if (!result) return [];
    return applyTableFilters(result.rows, result.columns.map((c) => ({
      key: c.key, kind: (c.type === 'date' ? 'date' : 'values') as 'date' | 'values', value: (row: Record<string, any>) => row[c.key],
    })), filters);
  }, [result, filters]);

  // Totals recomputed from the currently filtered rows.
  const filteredTotals = useMemo(() => {
    if (!result) return {};
    const totals: Record<string, number> = {};
    for (const col of result.columns) {
      if (col.total && isNumericType(col.type)) {
        totals[col.key] = filteredRows.reduce((sum, row) => sum + (Number(row[col.key]) || 0), 0);
      }
    }
    return totals;
  }, [result, filteredRows]);

  // Grouped view: sections keyed by the selected group-by column values, each
  // with its own subtotals. Only active when at least one groupable column is selected.
  const groups = useMemo(() => {
    if (!result || effectiveGroupBy.length === 0) return null;
    const totalCols = result.columns.filter((c) => c.total && isNumericType(c.type));
    const map = new Map<string, { label: string; rows: Record<string, any>[]; subtotals: Record<string, number> }>();
    for (const row of filteredRows) {
      const label = effectiveGroupBy.map((k) => String(row[k] ?? '—')).join(' · ');
      let g = map.get(label);
      if (!g) {
        g = { label, rows: [], subtotals: {} };
        for (const col of totalCols) g.subtotals[col.key] = 0;
        map.set(label, g);
      }
      g.rows.push(row);
      for (const col of totalCols) g.subtotals[col.key] += Number(row[col.key]) || 0;
    }
    return Array.from(map.values()).sort((a, b) => a.label.localeCompare(b.label));
  }, [result, filteredRows, effectiveGroupBy]); // eslint-disable-line react-hooks/exhaustive-deps

  const columns = useMemo(() => (result ? buildTableColumns(shownColumns, result.meta.currency) : []), [result, shownColumns]);

  // Build a footer-cells array (one per column, same order) for a totals row so
  // it renders inside the table and shares the exact column widths.
  function buildFooterCells(label: string, totals: Record<string, number>) {
    if (!result) return [];
    return buildFooterCellsFor(shownColumns, totals, result.meta.currency, label);
  }

  if (!entry) {
    return (
      <div style={styles.page}>
        <Button variant="ghost" onClick={() => navigate('/reports')}>{t('runner.back')}</Button>
        <p style={styles.errorText}>{t('runner.unknown', { id: reportId })}</p>
      </div>
    );
  }

  const hasTotals = result?.columns.some((c) => c.total) ?? false;


  return (
    <div style={styles.page}>
      <div style={styles.headerRow}>
        <div>
          <Button variant="ghost" onClick={() => navigate('/reports')}>{t('runner.back')}</Button>
          <h1 style={styles.title}>{t(`catalog.report.${entry.id}.title`)}</h1>
          <p style={styles.description}>{t(`catalog.report.${entry.id}.description`)}</p>
        </div>
      </div>

      <div style={styles.controlBar}>
        {asOf ? (
          // Always today (owner, 19 Nov 2026): shown, not chosen.
          <div style={styles.dateField}>
            <span style={styles.dateLabel}>{t('runner.asOf')}</span>
            <span style={styles.asOfValue}>{formatDay(toDate)}</span>
          </div>
        ) : (
          <>
            <div style={styles.dateField}>
              <label htmlFor="report-from" style={styles.dateLabel}>{t('runner.from')}</label>
              <DateInput
                id="report-from"
                value={fromDate}
                max={toDate || undefined}
                onChange={(val) => setFromDate(val)}
                style={styles.dateInput}
              />
            </div>
            <div style={styles.dateField}>
              <label htmlFor="report-to" style={styles.dateLabel}>{t('runner.to')}</label>
              <DateInput
                id="report-to"
                value={toDate}
                min={fromDate || undefined}
                onChange={(val) => setToDate(val)}
                style={styles.dateInput}
              />
            </div>
          </>
        )}
        {loading && <span style={styles.runningHint}>{t('runner.running')}</span>}
        {result && groupableColumns.length > 0 && (
          <div style={styles.groupInline}>
            <span style={styles.groupBarLabel}>{t('runner.groupBy')}</span>
            {groupableColumns.map((col) => (
              <label key={col.key} style={styles.groupCheck}>
                <input
                  type="checkbox"
                  checked={groupBy.includes(col.key)}
                  onChange={() => toggleGroupBy(col.key)}
                />
                {col.header}
              </label>
            ))}
          </div>
        )}
        <div style={styles.spacer} />
        <Button variant="outline" onClick={() => handleExport('csv')} loading={exporting === 'csv'} disabled={!result}>
          {t('runner.saveCsv')}
        </Button>
        <Button variant="outline" onClick={() => handleExport('pdf')} loading={exporting === 'pdf'} disabled={!result}>
          {t('runner.savePdf')}
        </Button>
      </div>

      {!businessId && (
        <p style={styles.hint}>{t('runner.selectBusiness')}</p>
      )}
      {businessId && rangeInvalid && (
        <p style={styles.hint}>{t('runner.rangeInvalid')}</p>
      )}
      {errorMsg && <p style={styles.errorText}>{errorMsg}</p>}

      {result && (
        <div style={styles.tableCard}>
          <div style={styles.resultMeta}>
            <span>{result.meta.businessName}</span>
            <span>
              {result.sections
                ? t('runner.range', { start: formatDay(result.meta.dateRange.start), end: formatDay(result.meta.dateRange.end) })
                : result.meta.asOf
                  ? t('runner.rowsAsOf', { shown: formatNumber(filteredRows.length), count: result.rows.length, total: formatNumber(result.rows.length), date: formatDay(result.meta.dateRange.end) })
                  : t('runner.rowsRange', { shown: formatNumber(filteredRows.length), count: result.rows.length, total: formatNumber(result.rows.length), start: formatDay(result.meta.dateRange.start), end: formatDay(result.meta.dateRange.end) })}
            </span>
          </div>

          {result.sections ? (
            <>
              {result.sections.map((section, secIdx) => {
                const secCols = buildTableColumns(section.columns, result.meta.currency);
                const hasSecTotals = section.columns.some((c) => c.total);
                const isLastSection = secIdx === result.sections!.length - 1;
                return (
                  <div key={section.id} style={{ ...styles.groupSection, ...(isLastSection ? {} : styles.sectionGap) }}>
                    <div style={styles.groupHeader}>{section.title} <span style={styles.groupCount}>({formatNumber(section.rows.length)})</span></div>
                    <Table
                      columns={secCols}
                      data={section.rows}
                      clientSort
                      fixedLayout
                      emptyMessage={t('runner.noData')}
                      footerRows={hasSecTotals && section.rows.length > 0
                        ? [{ cells: buildFooterCellsFor(section.columns, section.totals, result.meta.currency, t('runner.total')), strong: true }]
                        : undefined}
                    />
                  </div>
                );
              })}
            </>
          ) : groups ? (
            <>
              {groups.map((g, groupIdx) => {
                const isLast = groupIdx === groups.length - 1;
                const footerRows = [];
                if (hasTotals) {
                  footerRows.push({ cells: buildFooterCells(t('runner.subtotal'), g.subtotals) });
                  // The grand total rides on the last group's table so it shares
                  // that table's exact column widths and stays aligned.
                  if (isLast && filteredRows.length > 0) {
                    footerRows.push({ cells: buildFooterCells(t('runner.grandTotal'), filteredTotals), strong: true });
                  }
                }
                return (
                  <div key={g.label} style={styles.groupSection}>
                    <div style={styles.groupHeader}>{g.label} <span style={styles.groupCount}>({formatNumber(g.rows.length)})</span></div>
                    <Table
                      columns={columns}
                      data={g.rows}
                      clientSort
                      fixedLayout
                      emptyMessage={t('runner.noRows')}
                      footerRows={footerRows.length > 0 ? footerRows : undefined}
                    />
                  </div>
                );
              })}
            </>
          ) : (
            <Table
              columns={columns}
              data={filteredRows}
              clientSort
              fixedLayout
              filters={filters}
              onFiltersChange={setFilters}
              filterSource={result.rows}
              emptyMessage={t('runner.noData')}
              footerRows={hasTotals && filteredRows.length > 0 ? [{ cells: buildFooterCells(t('runner.grandTotal'), filteredTotals), strong: true }] : undefined}
            />
          )}
        </div>
      )}

      {!result && !loading && businessId && !rangeInvalid && (
        <p style={styles.hint}>{t('runner.generating')}</p>
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  page: { padding: 'var(--space-lg)' },
  headerRow: { display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 'var(--space-md)' },
  title: { fontSize: 'var(--page-title-size)', fontWeight: 'var(--page-title-weight)' as any, color: 'var(--color-text)', margin: 'var(--space-sm) 0 0' },
  description: { color: 'var(--color-text-secondary)', fontSize: 'var(--font-size-sm)', margin: '4px 0 0' },
  controlBar: { display: 'flex', alignItems: 'flex-end', gap: 'var(--space-md)', marginBottom: 'var(--space-md)', flexWrap: 'wrap' },
  dateField: { display: 'flex', flexDirection: 'column', gap: '4px' },
  dateLabel: { fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', fontWeight: 'var(--font-weight-medium)' as any },
  dateInput: { fontSize: 'var(--font-size-sm)', padding: '7px 9px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: 'var(--color-surface)', color: 'var(--color-text)', fontFamily: 'var(--font-family)' },
  // The As of date: plain text, the same height as a date field so the bar keeps its line.
  asOfValue: { fontSize: 'var(--font-size-sm)', padding: '7px 0', color: 'var(--color-text)', fontFamily: 'var(--font-family)', fontWeight: 'var(--font-weight-medium)' as React.CSSProperties['fontWeight'] },
  spacer: { flex: 1 },
  hint: { color: 'var(--color-text-secondary)', fontSize: 'var(--font-size-sm)' },
  runningHint: { color: 'var(--color-text-secondary)', fontSize: 'var(--font-size-sm)', paddingBottom: '9px' },
  cellLink: { color: 'var(--color-accent)', textDecoration: 'none', fontWeight: 'var(--font-weight-medium)' as any },
  errorText: { color: 'var(--color-danger, #b3261e)', fontSize: 'var(--font-size-sm)' },
  // No overflow clipping: it would stop the table header pinning while the page scrolls.
  tableCard: { background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', ['--table-header-bg' as any]: 'var(--color-surface)' },
  resultMeta: { display: 'flex', justifyContent: 'space-between', padding: 'var(--space-sm) var(--space-md)', fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', borderBottom: '1px solid var(--color-border)' },
  filterCell: { padding: '4px var(--space-md)', borderBottom: '1px solid var(--color-border)' },
  filterInput: { width: '100%', fontSize: 'var(--font-size-xs)', padding: '4px 6px', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: 'var(--color-surface)', color: 'var(--color-text)' },
  groupInline: { display: 'flex', alignItems: 'center', gap: 'var(--space-md)', paddingBottom: '7px', marginLeft: '10px' },
  groupBarLabel: { fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)', fontWeight: 'var(--font-weight-bold)' as any, textTransform: 'uppercase', letterSpacing: '0.04em' },
  groupCheck: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: 'var(--font-size-sm)', color: 'var(--color-text)', cursor: 'pointer' },
  groupSection: { borderBottom: '1px solid var(--color-border)' },
  sectionGap: { marginBottom: 'var(--space-xl)' },
  groupHeader: { padding: 'var(--space-sm) var(--space-md)', background: 'var(--color-surface-hover)', fontWeight: 'var(--font-weight-bold)' as any, fontSize: 'var(--font-size-sm)', color: 'var(--color-text)' },
  groupCount: { color: 'var(--color-text-secondary)', fontWeight: 'var(--font-weight-medium)' as any, fontSize: 'var(--font-size-xs)' },
};
