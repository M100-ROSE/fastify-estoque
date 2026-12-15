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
      localizacao TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario TEXT NOT NULL UNIQUE,
      senha_hash TEXT NOT NULL
    );
  `)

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
  }
}

export function listarComponentes(db, { categoria, busca } = {}) {
  const condicoes = []
  const params = []
  if (categoria) {
    condicoes.push('categoria = ?')
    params.push(categoria)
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

export function buscarComponente(db, id) {
  return paraComponente(db.prepare('SELECT * FROM componentes WHERE id = ?').get(id))
}

export function criarComponente(db, dados) {
  const info = db
    .prepare(
      'INSERT INTO componentes (nome, categoria, quantidade, preco_centavos, localizacao) VALUES (?, ?, ?, ?, ?)',
    )
    .run(dados.nome.trim(), dados.categoria.trim(), dados.quantidade, dados.precoCentavos, dados.localizacao ?? '')
  return buscarComponente(db, Number(info.lastInsertRowid))
}

export function atualizarComponente(db, id, dados) {
  const atual = buscarComponente(db, id)
  if (!atual) return null
  const novo = { ...atual, ...dados }
  const erro = validarComponente(novo)
  if (erro) throw new Error(erro)
  db.prepare(
    'UPDATE componentes SET nome = ?, categoria = ?, quantidade = ?, preco_centavos = ?, localizacao = ? WHERE id = ?',
  ).run(novo.nome.trim(), novo.categoria.trim(), novo.quantidade, novo.precoCentavos, novo.localizacao ?? '', id)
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
  return buscarComponente(db, id)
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
  return {
    itens: Number(linha.itens),
    unidades: Number(linha.unidades),
    valorCentavos: Number(linha.valor_centavos),
  }
}
