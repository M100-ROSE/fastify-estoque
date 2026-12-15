import { DatabaseSync } from 'node:sqlite'
import { hashSenha } from './auth.js'

/**
 * Banco SQLite usando o módulo nativo `node:sqlite` (Node 24) — sem dependências.
 * Por padrão, banco em memória (ideal para testes); em produção passe um caminho de arquivo.
 */
export function criarBanco(caminho = ':memory:') {
  const db = new DatabaseSync(caminho)

  db.exec(`
    CREATE TABLE IF NOT EXISTS componentes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      categoria TEXT NOT NULL,
      quantidade INTEGER NOT NULL DEFAULT 0,
      preco_centavos INTEGER NOT NULL DEFAULT 0,
      localizacao TEXT NOT NULL DEFAULT '',
      estoque_minimo INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS movimentacoes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      componente_id INTEGER NOT NULL,
      delta INTEGER NOT NULL,
      quantidade_resultante INTEGER NOT NULL,
      criado_em TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT NOT NULL UNIQUE,
      senha_hash TEXT NOT NULL
    );
  `)

  // Migração para bancos criados antes do estoque mínimo existir.
  const colunas = db.prepare('PRAGMA table_info(componentes)').all().map((c) => c.name)
  if (!colunas.includes('estoque_minimo')) {
    db.exec('ALTER TABLE componentes ADD COLUMN estoque_minimo INTEGER NOT NULL DEFAULT 0')
  }
  const existe = db.prepare('SELECT COUNT(*) AS total FROM usuarios').get()
  if (existe.total === 0) {
    db.prepare('INSERT INTO usuarios (usuario, senha_hash) VALUES (?, ?)')
      .run('admin', hashSenha('admin', 'm1000senha'))
  }

  return db
}

export function validarComponente(corpo) {
  if (!corpo || typeof corpo !== 'object') return 'Corpo inválido.'
  const { nome, categoria, quantidade, precoCentavos } = corpo
  if (typeof nome !== 'string' || nome.trim() === '') return 'Informe o nome do componente.'
  if (typeof categoria !== 'string' || categoria.trim() === '') return 'Informe a categoria.'
  if (!Number.isInteger(quantidade) || quantidade < 0) return 'Quantidade deve ser um inteiro ≥ 0.'
  if (!Number.isInteger(precoCentavos) || precoCentavos < 0) return 'Preço deve ser um inteiro ≥ 0 (centavos).'
  const estoqueMinimo = corpo.estoqueMinimo ?? 0
  if (!Number.isInteger(estoqueMinimo) || estoqueMinimo < 0) return 'Estoque mínimo deve ser um inteiro ≥ 0.'
  return null
}

function paraComponente(linha) {
  if (!linha) return null
  return {
    id: linha.id,
    nome: linha.nome,
    categoria: linha.categoria,
    quantidade: linha.quantidade,
    precoCentavos: linha.preco_centavos,
    localizacao: linha.localizacao,
    estoqueMinimo: linha.estoque_minimo ?? 0,
    baixoEstoque: linha.quantidade <= (linha.estoque_minimo ?? 0),
  }
}

export function listarComponentes(db, { categoria, busca, somenteBaixo } = {}) {
  const condicoes = []
  const params = []
  if (categoria) {
    condicoes.push('categoria = ?')
    params.push(categoria)
  }
  if (somenteBaixo) {
    condicoes.push('quantidade <= estoque_minimo')
  }
  if (busca) {
    condicoes.push('lower(nome) LIKE lower(?)')
    params.push(`%${busca}%`)
  }
  const where = condicoes.length ? `WHERE ${condicoes.join(' AND ')}` : ''
  const linhas = db
    .prepare(`SELECT * FROM componentes ${where} ORDER BY nome`)
    .all(...params)
  return linhas.map(paraComponente)
}

/** Lista com paginação: { componentes (fatia), total, limite, deslocamento }. */
export function listarComponentesPaginado(db, { categoria, busca, somenteBaixo, limite, deslocamento } = {}) {
  const todos = listarComponentes(db, { categoria, busca, somenteBaixo })
  const lim = Math.min(200, Math.max(1, Math.round(Number(limite)) || 50))
  const des = Math.max(0, Math.round(Number(deslocamento)) || 0)
  return {
    componentes: todos.slice(des, des + lim),
    total: todos.length,
    limite: lim,
    deslocamento: des,
  }
}

export function buscarComponente(db, id) {
  return paraComponente(db.prepare('SELECT * FROM componentes WHERE id = ?').get(id))
}

export function criarComponente(db, dados) {
  const info = db
    .prepare(
      'INSERT INTO componentes (nome, categoria, quantidade, preco_centavos, localizacao, estoque_minimo) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .run(dados.nome.trim(), dados.categoria.trim(), dados.quantidade, dados.precoCentavos, dados.localizacao ?? '', dados.estoqueMinimo ?? 0)
  return buscarComponente(db, Number(info.lastInsertRowid))
}

export function atualizarComponente(db, id, dados) {
  const atual = buscarComponente(db, id)
  if (!atual) return null
  const novo = { ...atual, ...dados }
  const erro = validarComponente(novo)
  if (erro) throw new Error(erro)
  db.prepare(
    'UPDATE componentes SET nome = ?, categoria = ?, quantidade = ?, preco_centavos = ?, localizacao = ?, estoque_minimo = ? WHERE id = ?',
  ).run(novo.nome.trim(), novo.categoria.trim(), novo.quantidade, novo.precoCentavos, novo.localizacao ?? '', novo.estoqueMinimo ?? 0, id)
  return buscarComponente(db, id)
}

export function removerComponente(db, id) {
  const info = db.prepare('DELETE FROM componentes WHERE id = ?').run(id)
  return info.changes > 0
}

/** Movimenta o estoque (delta positivo entra, negativo sai). Nunca deixa negativo. */
export function movimentar(db, id, delta) {
  const atual = buscarComponente(db, id)
  if (!atual) return null
  if (!Number.isInteger(delta) || delta === 0) throw new Error('Informe um delta inteiro diferente de zero.')
  const novaQuantidade = atual.quantidade + delta
  if (novaQuantidade < 0) throw new Error('Estoque insuficiente para essa saída.')
  db.prepare('UPDATE componentes SET quantidade = ? WHERE id = ?').run(novaQuantidade, id)
  db.prepare(
    'INSERT INTO movimentacoes (componente_id, delta, quantidade_resultante, criado_em) VALUES (?, ?, ?, ?)',
  ).run(id, delta, novaQuantidade, new Date().toISOString())
  return buscarComponente(db, id)
}

/** Histórico de movimentações de um componente, da mais recente à mais antiga. */
export function listarMovimentacoes(db, id) {
  return db
    .prepare('SELECT * FROM movimentacoes WHERE componente_id = ? ORDER BY id DESC')
    .all(id)
    .map((linha) => ({
      id: linha.id,
      componenteId: linha.componente_id,
      delta: linha.delta,
      quantidadeResultante: linha.quantidade_resultante,
      criadoEm: linha.criado_em,
    }))
}

/** Resumo agrupado por categoria: itens, unidades, valor e baixos por categoria. */
export function resumoCategorias(db) {
  return db
    .prepare(
      `SELECT categoria,
              COUNT(*) AS itens,
              COALESCE(SUM(quantidade), 0) AS unidades,
              COALESCE(SUM(quantidade * preco_centavos), 0) AS valor_centavos,
              SUM(CASE WHEN quantidade <= estoque_minimo THEN 1 ELSE 0 END) AS itens_baixos
         FROM componentes
        GROUP BY categoria
        ORDER BY categoria`,
    )
    .all()
    .map((linha) => ({
      categoria: linha.categoria,
      itens: Number(linha.itens),
      unidades: Number(linha.unidades),
      valorCentavos: Number(linha.valor_centavos),
      itensBaixos: Number(linha.itens_baixos),
    }))
}

function campoCsv(valor) {
  const texto = String(valor ?? '')
  return /[";\n\r]/.test(texto) ? `"${texto.replace(/"/g, '""')}"` : texto
}

/** Exporta os componentes em CSV (separador ';', BOM UTF-8 para o Excel abrir certo). */
export function paraCsvComponentes(db, { categoria, somenteBaixo } = {}) {
  const componentes = listarComponentes(db, { categoria, somenteBaixo })
  const linhas = ['id;nome;categoria;quantidade;precoCentavos;estoqueMinimo;localizacao;baixoEstoque']
  for (const c of componentes) {
    linhas.push(
      [
        c.id,
        campoCsv(c.nome),
        campoCsv(c.categoria),
        c.quantidade,
        c.precoCentavos,
        c.estoqueMinimo,
        campoCsv(c.localizacao),
        c.baixoEstoque ? 'sim' : 'nao',
      ].join(';'),
    )
  }
  return `\uFEFF${linhas.join('\n')}`
}

/**
 * Importa uma lista de componentes em lote.
 * Itens inválidos são pulados e reportados com o índice original;
 * os válidos são criados normalmente. Retorna { importados, erros, componentes }.
 */
export function importarComponentes(db, itens) {
  if (!Array.isArray(itens) || itens.length === 0) {
    throw new Error('Envie um array não vazio de componentes.')
  }
  if (itens.length > 500) {
    throw new Error('Importação limitada a 500 itens por vez.')
  }
  const erros = []
  const componentes = []
  itens.forEach((item, indice) => {
    const erro = validarComponente(item)
    if (erro) {
      erros.push({ indice, erro })
    } else {
      componentes.push(criarComponente(db, item))
    }
  })
  return { importados: componentes.length, erros, componentes }
}

export function resumoEstoque(db) {
  const linha = db
    .prepare(
      `SELECT COUNT(*) AS itens,
              COALESCE(SUM(quantidade), 0) AS unidades,
              COALESCE(SUM(quantidade * preco_centavos), 0) AS valor_centavos
         FROM componentes`,
    )
    .get()
  const baixos = db
    .prepare('SELECT COUNT(*) AS total FROM componentes WHERE quantidade <= estoque_minimo')
    .get()
  return {
    itens: Number(linha.itens),
    unidades: Number(linha.unidades),
    valorCentavos: Number(linha.valor_centavos),
    itensBaixos: Number(baixos.total),
  }
}
