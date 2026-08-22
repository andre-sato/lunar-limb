/**
 * O `?next=` do login é um destino de redirecionamento vindo da URL. Estes
 * testes existem para que ele continue sendo só um caminho interno.
 */

import { describe, expect, it } from 'vitest';
import { safeNextPath } from '../src/lib/auth/next-url';

const BASE = 'https://portal.example';
const BS = String.fromCharCode(92);
const TAB = String.fromCharCode(9);

describe('safeNextPath', () => {
	it('preserva um caminho interno com query e âncora', () => {
		expect(safeNextPath('/docs/guia?x=1#secao', BASE)).toBe('/docs/guia?x=1#secao');
	});

	it('ausente ou vazio cai na raiz', () => {
		expect(safeNextPath(null, BASE)).toBe('/');
		expect(safeNextPath(undefined, BASE)).toBe('/');
		expect(safeNextPath('', BASE)).toBe('/');
	});

	it('recusa URL absoluta para outro site', () => {
		expect(safeNextPath('https://evil.example/phish', BASE)).toBe('/');
	});

	it('recusa o caminho relativo a protocolo', () => {
		expect(safeNextPath('//evil.example', BASE)).toBe('/');
	});

	it('recusa a variante com contrabarra', () => {
		// O caso que a checagem por prefixo aprovava: começa com `/`, não começa
		// com `//`, e mesmo assim o navegador carrega `https://evil.example/`,
		// porque `\` vale `/` no analisador de URL.
		expect(safeNextPath('/' + BS + 'evil.example', BASE)).toBe('/');
		expect(safeNextPath('/' + BS + BS + 'evil.example', BASE)).toBe('/');
		expect(safeNextPath('/' + BS + '/evil.example', BASE)).toBe('/');
	});

	it('recusa contrabarra e tabulação usadas para remontar `//`', () => {
		expect(safeNextPath('/' + TAB + '/evil.example', BASE)).toBe('/');
	});

	it('recusa esquemas que não são navegação interna', () => {
		expect(safeNextPath('javascript:alert(1)', BASE)).toBe('/');
		expect(safeNextPath('data:text/html,<script>alert(1)</script>', BASE)).toBe('/');
	});

	it('recusa o mesmo host em outro protocolo', () => {
		// Rebaixar https para http num redirecionamento pós-login exporia o
		// cookie de sessão numa requisição em texto claro.
		expect(safeNextPath('http://portal.example/painel', BASE)).toBe('/');
	});

	it('devolve o caminho já normalizado, não o texto aprovado', () => {
		expect(safeNextPath('https://portal.example/painel', BASE)).toBe('/painel');
	});
});
