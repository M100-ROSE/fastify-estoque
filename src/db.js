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
      criado_em TEXT NOT NULL,
      tipo TEXT,
      quantidade INTEGER,
      motivo TEXT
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
  // Migração das movimentações legadas (só `delta`) para tipo/quantidade/motivo.
  const colunasMov = db.prepare('PRAGMA table_info(movimentacoes)').all().map((c) => c.name)
  if (!colunasMov.includes('tipo')) {
    db.exec('ALTER TABLE movimentacoes ADD COLUMN tipo TEXT')
  }
  if (!colunasMov.includes('quantidade')) {
    db.exec('ALTER TABLE movimentacoes ADD COLUMN quantidade INTEGER')
  }
  if (!colunasMov.includes('motivo')) {
    db.exec('ALTER TABLE movimentacoes ADD COLUMN motivo TEXT')
  }
  db.exec(
    `UPDATE movimentacoes
        SET tipo = CASE WHEN delta >= 0 THEN 'entrada' ELSE 'saida' END,
            quantidade = ABS(delta),
            motivo = COALESCE(motivo, '')
      WHERE tipo IS NULL OR quantidade IS NULL`,
  )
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

/**
 * Valida o corpo de POST /componentes/:id/movimentacoes (e alias /itens/...).
 * Contrato: { tipo: 'entrada' | 'saida', quantidade: inteiro > 0, motivo?: texto }.
 */
export function validarMovimentacao(corpo) {
  if (!corpo || typeof corpo !== 'object') return 'Corpo inválido.'
  if (corpo.tipo !== 'entrada' && corpo.tipo !== 'saida') {
    return "Tipo deve ser 'entrada' ou 'saida'."
  }
  if (!Number.isInteger(corpo.quantidade) || corpo.quantidade <= 0) {
    return 'Quantidade deve ser um inteiro maior que zero.'
  }
  if (corpo.motivo !== undefined && corpo.motivo !== null) {
    if (typeof corpo.motivo !== 'string') return 'Motivo deve ser um texto.'
    if (corpo.motivo.trim().length > 500) return 'Motivo deve ter no máximo 500 caracteres.'
  }
  return null
}

/** Executa `fn` numa transação: COMMIT em caso de sucesso, ROLLBACK se lançar. */
function transacionar(db, fn) {
  db.exec('BEGIN')
  try {
    const resultado = fn()
    db.exec('COMMIT')
    return resultado
  } catch (erro) {
    db.exec('ROLLBACK')
    throw erro
  }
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
  transacionar(db, () => {
    db.prepare(
      'UPDATE componentes SET nome = ?, categoria = ?, quantidade = ?, preco_centavos = ?, localizacao = ?, estoque_minimo = ? WHERE id = ?',
    ).run(novo.nome.trim(), novo.categoria.trim(), novo.quantidade, novo.precoCentavos, novo.localizacao ?? '', novo.estoqueMinimo ?? 0, id)
    // Consistência (ver README): o PUT continua podendo editar `quantidade`
    // diretamente, mas quando ela muda registramos uma movimentação de ajuste
    // (entrada se aumentou, saída se diminuiu) com quantidade_resultante =
    // novo saldo. Assim o histórico sempre reflete o saldo atual e as
    // próximas movimentações partem desse saldo.
    if (novo.quantidade !== atual.quantidade) {
      const diferenca = novo.quantidade - atual.quantidade
      db.prepare(
        'INSERT INTO movimentacoes (componente_id, delta, quantidade_resultante, criado_em, tipo, quantidade, motivo) VALUES (?, ?, ?, ?, ?, ?, ?)',
      ).run(
        id,
        diferenca,
        novo.quantidade,
        new Date().toISOString(),
        diferenca > 0 ? 'entrada' : 'saida',
        Math.abs(diferenca),
        'Ajuste manual via PUT',
      )
    }
  })
  return buscarComponente(db, id)
}

export function removerComponente(db, id) {
  let removeu = false
  transacionar(db, () => {
    // Sem FK declarada (compatível com bancos antigos): apaga junto o histórico.
    db.prepare('DELETE FROM movimentacoes WHERE componente_id = ?').run(id)
    const info = db.prepare('DELETE FROM componentes WHERE id = ?').run(id)
    removeu = info.changes > 0
  })
  return removeu
}

function paraMovimentacao(linha) {
  // Expõe os dois formatos: o novo (itemId/tipo/quantidade/motivo) e o legado
  // (componenteId/delta), para os clientes existentes continuarem funcionando.
  const tipo = linha.tipo ?? (linha.delta >= 0 ? 'entrada' : 'saida')
  return {
    id: linha.id,
    itemId: linha.componente_id,
    componenteId: linha.componente_id,
    tipo,
    quantidade: linha.quantidade ?? Math.abs(linha.delta),
    delta: linha.delta,
    motivo: linha.motivo ?? '',
    quantidadeResultante: linha.quantidade_resultante,
    criadoEm: linha.criado_em,
    ...(linha.nome !== undefined ? { nome: linha.nome, itemNome: linha.nome } : {}),
  }
}

/**
 * Registra uma movimentação nova ({ tipo, quantidade > 0, motivo? }) e ajusta
 * o saldo do componente na mesma transação. Entrada soma, saída subtrai e é
 * barrada (422, mensagem em pt-BR) se for maior que o estoque atual — o saldo
 * nunca fica negativo e, nesse caso, nada é gravado. Retorna a movimentação
 * criada ou null se o item não existir.
 */
export function registrarMovimentacao(db, id, { tipo, quantidade, motivo } = {}) {
  const atual = buscarComponente(db, id)
  if (!atual) return null
  const erro = validarMovimentacao({ tipo, quantidade, motivo })
  if (erro) throw Object.assign(new Error(erro), { statusCode: 400 })
  const delta = tipo === 'entrada' ? quantidade : -quantidade
  const novaQuantidade = atual.quantidade + delta
  if (novaQuantidade < 0) {
    throw Object.assign(
      new Error(
        `Estoque insuficiente: saída de ${quantidade} unidade(s), mas o estoque atual é de ${atual.quantidade}.`,
      ),
      { statusCode: 422 },
    )
  }
  const criadoEm = new Date().toISOString()
  let movimentacaoId
  transacionar(db, () => {
    db.prepare('UPDATE componentes SET quantidade = ? WHERE id = ?').run(novaQuantidade, id)
    const info = db
      .prepare(
        'INSERT INTO movimentacoes (componente_id, delta, quantidade_resultante, criado_em, tipo, quantidade, motivo) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, delta, novaQuantidade, criadoEm, tipo, quantidade, typeof motivo === 'string' ? motivo.trim() : '')
    movimentacaoId = Number(info.lastInsertRowid)
  })
  return paraMovimentacao(
    db.prepare('SELECT * FROM movimentacoes WHERE id = ?').get(movimentacaoId),
  )
}

/** Movimenta o estoque (legado: delta positivo entra, negativo sai). Nunca deixa negativo. */
export function movimentar(db, id, delta, motivo) {
  const atual = buscarComponente(db, id)
  if (!atual) return null
  if (!Number.isInteger(delta) || delta === 0) throw new Error('Informe um delta inteiro diferente de zero.')
  try {
    registrarMovimentacao(db, id, {
      tipo: delta > 0 ? 'entrada' : 'saida',
      quantidade: Math.abs(delta),
      motivo,
    })
  } catch (erro) {
    // Contrato legado do POST /componentes/:id/movimentar: 400 com esta mensagem.
    if (erro.statusCode === 422) {
      throw Object.assign(new Error('Estoque insuficiente para essa saída.'), { statusCode: 400 })
    }
    throw erro
  }
  return buscarComponente(db, id)
}

/** Histórico de movimentações de um componente, da mais recente à mais antiga. */
export function listarMovimentacoes(db, id) {
  return db
    .prepare('SELECT * FROM movimentacoes WHERE componente_id = ? ORDER BY id DESC')
    .all(id)
    .map(paraMovimentacao)
}

function interpretarData(valor) {
  if (typeof valor !== 'string' || valor.trim() === '') return null
  const texto = valor.trim()
  const somenteData = /^\d{4}-\d{2}-\d{2}$/.test(texto)
  const data = new Date(somenteData ? `${texto}T00:00:00.000Z` : texto)
  return Number.isNaN(data.getTime()) ? null : { data, somenteData }
}

/**
 * Resolve os filtros `tipo`, `de` e `ate` de GET /movimentacoes.
 * `de`/`ate` aceitam data (AAAA-MM-DD) ou ISO completo: data sozinha em `ate`
 * cobre o dia inteiro (fim exclusivo = dia seguinte). Retorna erro ou o
 * período normalizado { tipo, inicio, fim, fimInclusivo } (ISO ou null).
 */
export function resolverPeriodoMovimentacoes({ tipo, de, ate } = {}) {
  if (tipo !== undefined && tipo !== null && tipo !== '' && tipo !== 'entrada' && tipo !== 'saida') {
    return { erro: "Filtro tipo deve ser 'entrada' ou 'saida'." }
  }
  let inicio = null
  let fim = null
  let fimInclusivo = true
  if (de !== undefined && de !== null && de !== '') {
    const interpretada = interpretarData(de)
    if (!interpretada) return { erro: 'Filtro de deve ser uma data válida (AAAA-MM-DD ou ISO).' }
    inicio = interpretada.data.toISOString()
  }
  if (ate !== undefined && ate !== null && ate !== '') {
    const interpretada = interpretarData(ate)
    if (!interpretada) return { erro: 'Filtro ate deve ser uma data válida (AAAA-MM-DD ou ISO).' }
    if (interpretada.somenteData) {
      fim = new Date(interpretada.data.getTime() + 24 * 60 * 60 * 1000).toISOString()
      fimInclusivo = false
    } else {
      fim = interpretada.data.toISOString()
    }
  }
  if (inicio && fim && new Date(inicio) >= new Date(fim)) {
    return { erro: 'Período inválido: de deve ser anterior a ate.' }
  }
  return { tipo: tipo || null, inicio, fim, fimInclusivo }
}

/** Lista global de movimentações (mais recentes primeiro) com filtros. */
export function listarMovimentacoesGerais(db, { tipo, inicio, fim, fimInclusivo = true, componenteId } = {}) {
  const condicoes = []
  const params = []
  if (tipo) {
    condicoes.push("COALESCE(m.tipo, CASE WHEN m.delta >= 0 THEN 'entrada' ELSE 'saida' END) = ?")
    params.push(tipo)
  }
  if (componenteId !== undefined && componenteId !== null && componenteId !== '') {
    condicoes.push('m.componente_id = ?')
    params.push(Number(componenteId))
  }
  if (inicio) {
    condicoes.push('m.criado_em >= ?')
    params.push(inicio)
  }
  if (fim) {
    condicoes.push(fimInclusivo ? 'm.criado_em <= ?' : 'm.criado_em < ?')
    params.push(fim)
  }
  const where = condicoes.length ? `WHERE ${condicoes.join(' AND ')}` : ''
  return db
    .prepare(
      `SELECT m.*, c.nome AS nome
         FROM movimentacoes m
         LEFT JOIN componentes c ON c.id = m.componente_id
        ${where}
        ORDER BY m.id DESC`,
    )
    .all(...params)
    .map(paraMovimentacao)
}

/** Intervalo [inicio, fim) do mês AAAA-MM em UTC. Retorna null se o formato for inválido. */
export function intervaloDoMes(mes) {
  if (typeof mes !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(mes)) return null
  const [ano, mesNumero] = mes.split('-').map(Number)
  const inicio = new Date(Date.UTC(ano, mesNumero - 1, 1))
  const fim = new Date(Date.UTC(ano, mesNumero, 1))
  return { mes, inicio: inicio.toISOString(), fim: fim.toISOString() }
}

/**
 * Resumo de movimentações de um mês: total por tipo (quantidade e nº de
 * lançamentos) e principais itens (top 10 por unidades movimentadas).
 */
export function resumoMovimentacoes(db, mes) {
  const intervalo = intervaloDoMes(mes) ?? intervaloDoMes(new Date().toISOString().slice(0, 7))
  const tipoSql = "COALESCE(m.tipo, CASE WHEN m.delta >= 0 THEN 'entrada' ELSE 'saida' END)"
  const qtdSql = 'COALESCE(m.quantidade, ABS(m.delta))'
  const porTipoLinhas = db
    .prepare(
      `SELECT ${tipoSql} AS tipo, SUM(${qtdSql}) AS quantidade, COUNT(*) AS movimentacoes
         FROM movimentacoes m
        WHERE m.criado_em >= ? AND m.criado_em < ?
        GROUP BY tipo`,
    )
    .all(intervalo.inicio, intervalo.fim)
  const porTipo = { entrada: 0, saida: 0 }
  const contagemPorTipo = { entrada: 0, saida: 0 }
  for (const linha of porTipoLinhas) {
    porTipo[linha.tipo] = Number(linha.quantidade)
    contagemPorTipo[linha.tipo] = Number(linha.movimentacoes)
  }
  const porItem = db
    .prepare(
      `SELECT m.componente_id AS componente_id,
              c.nome AS nome,
              COALESCE(SUM(CASE WHEN ${tipoSql} = 'entrada' THEN ${qtdSql} END), 0) AS entradas,
              COALESCE(SUM(CASE WHEN ${tipoSql} = 'saida' THEN ${qtdSql} END), 0) AS saidas,
              COUNT(*) AS movimentacoes
         FROM movimentacoes m
         LEFT JOIN componentes c ON c.id = m.componente_id
        WHERE m.criado_em >= ? AND m.criado_em < ?
        GROUP BY m.componente_id, c.nome
        ORDER BY (entradas + saidas) DESC, c.nome
        LIMIT 10`,
    )
    .all(intervalo.inicio, intervalo.fim)
    .map((linha) => ({
      itemId: linha.componente_id,
      componenteId: linha.componente_id,
      nome: linha.nome,
      entradas: Number(linha.entradas),
      saidas: Number(linha.saidas),
      movimentacoes: Number(linha.movimentacoes),
    }))
  return {
    mes: intervalo.mes,
    periodo: { de: intervalo.inicio, ate: intervalo.fim, fimExclusivo: intervalo.fim },
    entradas: porTipo.entrada,
    saidas: porTipo.saida,
    totalEntradas: porTipo.entrada,
    totalSaidas: porTipo.saida,
    porTipo: [
      { tipo: 'entrada', quantidade: porTipo.entrada, movimentacoes: contagemPorTipo.entrada },
      { tipo: 'saida', quantidade: porTipo.saida, movimentacoes: contagemPorTipo.saida },
    ],
    porItem,
    principaisItens: porItem,
  }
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
  const movimentacoesMes = resumoMovimentacoes(db)
  return {
    itens: Number(linha.itens),
    unidades: Number(linha.unidades),
    valorCentavos: Number(linha.valor_centavos),
    itensBaixos: Number(baixos.total),
    entradasMes: movimentacoesMes.entradas,
    saidasMes: movimentacoesMes.saidas,
    movimentacoesMes: {
      mes: movimentacoesMes.mes,
      entradas: movimentacoesMes.entradas,
      saidas: movimentacoesMes.saidas,
    },
  }
}
