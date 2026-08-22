/**
 * Nenhum arquivo de código-fonte deve conter um byte NUL.
 *
 * Não é purismo. Um NUL literal no fonte faz o Git classificar o arquivo como
 * binário, e a partir daí:
 *
 * - o `.gitattributes` (`* text=auto eol=lf`) para de normalizar o fim de linha
 *   daquele arquivo, que é como um arquivo volta a ser CRLF sozinho;
 * - o diff vira "Binary files differ", então a revisão deixa de mostrar o que
 *   mudou — exatamente no arquivo que ninguém consegue inspecionar a olho nu.
 *
 * O caso real foi `src/lib/impact/engine.ts`, que usava um NUL cru como
 * separador de chave. A intenção estava certa; o que faltava era escrevê-lo como
 * escape (`\u0000`), que produz o mesmo caractere em execução e mantém o arquivo
 * como texto.
 */

import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

/** Os arquivos versionados que são texto por natureza. */
function trackedSourceFiles(): string[] {
	const output = execFileSync('git', ['ls-files', '-z'], {
		cwd: process.cwd(),
		encoding: 'utf-8',
		maxBuffer: 32 * 1024 * 1024,
	});

	return output
		.split('\0')
		.filter(Boolean)
		.filter((file) => /\.(ts|tsx|js|mjs|cjs|astro|json|md|mdx|yaml|yml|css|html|sql)$/i.test(file));
}

describe('bytes do código-fonte', () => {
	it('nenhum arquivo versionado contém byte NUL', () => {
		const offenders: string[] = [];

		for (const file of trackedSourceFiles()) {
			let bytes: Buffer;
			try {
				bytes = readFileSync(file);
			} catch {
				// Arquivo versionado mas ausente do disco (checkout parcial): não é o
				// que este teste mede.
				continue;
			}
			if (bytes.includes(0)) offenders.push(file);
		}

		expect(offenders).toEqual([]);
	});
});
