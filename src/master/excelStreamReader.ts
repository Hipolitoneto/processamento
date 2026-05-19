import * as fs from 'fs';
import * as path from 'path';
import * as ExcelJS from 'exceljs';
import type { ExcelRow } from '../queue/types';

/**
 * As tipagens públicas do exceljs não expõem o nome da planilha no
 * `WorksheetReader`, mas em runtime ele é populado durante o parse.
 * Tipagem local para acessá-lo com segurança.
 */
type NamedWorksheetReader = ExcelJS.stream.xlsx.WorksheetReader & {
  name?: string;
};

export interface ExcelStreamOptions {
  /** Caminho absoluto ou relativo do arquivo .xlsx. */
  filePath: string;
  /** Nome da planilha a ler. Quando omitido, a primeira é utilizada. */
  sheetName?: string;
  /**
   * Quando true (default) a primeira linha é tratada como cabeçalho e
   * usada como chave dos objetos retornados. Caso falso, as chaves são
   * "col_1", "col_2", ... pela ordem das colunas.
   */
  firstRowIsHeader?: boolean;
}

/**
 * Leitor em STREAM de arquivos .xlsx baseado em `exceljs`.
 *
 * Por que stream?
 *  - Arquivos Excel pesados (centenas de MB / milhões de linhas) não cabem
 *    em RAM se carregados via `workbook.xlsx.readFile()`.
 *  - O `WorkbookReader` faz parse incremental, permitindo iterar linha a
 *    linha mantendo um footprint de memória ~constante.
 *
 * Retorna um async iterator de objetos `ExcelRow` prontos para serem
 * agrupados em lotes (batches) e despachados para a fila.
 */
export async function* streamExcelRows(options: ExcelStreamOptions): AsyncGenerator<ExcelRow, void, void> {
  const { filePath, sheetName, firstRowIsHeader = true } = options;

  const resolvedPath = path.resolve(filePath);
  if (!fs.existsSync(resolvedPath)) {
    throw new Error(`Arquivo Excel não encontrado: ${resolvedPath}`);
  }

  const workbookReader = new ExcelJS.stream.xlsx.WorkbookReader(resolvedPath, {
    entries: 'emit',
    sharedStrings: 'cache',
    hyperlinks: 'ignore',
    styles: 'ignore',
    worksheets: 'emit',
  });

  let processedTargetSheet = false;

  for await (const worksheetReader of workbookReader) {
    if (processedTargetSheet) {
      break;
    }

    const sheetReader = worksheetReader as NamedWorksheetReader;
    const matchesTarget = !sheetName || sheetReader.name === sheetName;
    if (!matchesTarget) {
      for await (const _row of worksheetReader) {
        void _row;
      }
      continue;
    }

    let headers: string[] | null = null;

    for await (const row of worksheetReader) {
      const values = extractRowValues(row);

      if (isEmptyRow(values)) {
        continue;
      }

      if (firstRowIsHeader && headers === null) {
        headers = values.map((value, index) => {
          const headerText = value === null || value === undefined ? '' : String(value).trim();
          return headerText.length > 0 ? headerText : `col_${index + 1}`;
        });
        continue;
      }

      const effectiveHeaders =
        headers ?? values.map((_, index) => `col_${index + 1}`);

      const rowObject: ExcelRow = {};
      for (let i = 0; i < effectiveHeaders.length; i += 1) {
        rowObject[effectiveHeaders[i]] = values[i] ?? null;
      }

      yield rowObject;
    }

    processedTargetSheet = true;
  }

  if (!processedTargetSheet) {
    throw new Error(
      sheetName
        ? `Planilha "${sheetName}" não encontrada em ${resolvedPath}`
        : `Nenhuma planilha encontrada em ${resolvedPath}`,
    );
  }
}

/**
 * Extrai os valores de uma linha em stream. `row.values` no exceljs é
 * indexado a partir de 1 (a posição 0 é sempre `undefined`), portanto
 * normalizamos para um array 0-based e simplificamos tipos compostos
 * (fórmulas, hyperlinks, rich text) em valores primitivos serializáveis.
 */
function extractRowValues(row: ExcelJS.Row): unknown[] {
  const raw = row.values;
  const asArray = Array.isArray(raw) ? raw : Object.values(raw ?? {});
  const trimmed = asArray.slice(1);
  return trimmed.map((value) => normalizeCellValue(value));
}

function normalizeCellValue(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if ('text' in obj) {
      return obj.text;
    }
    if ('result' in obj) {
      return obj.result;
    }
    if ('richText' in obj && Array.isArray(obj.richText)) {
      return obj.richText.map((segment) => (segment as { text?: string }).text ?? '').join('');
    }
    if (value instanceof Date) {
      return value.toISOString();
    }
  }
  return value;
}

function isEmptyRow(values: unknown[]): boolean {
  return values.every(
    (value) => value === null || value === undefined || (typeof value === 'string' && value.trim() === ''),
  );
}
