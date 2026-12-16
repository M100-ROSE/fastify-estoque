# Estoque de Componentes — Fastify + SQLite · M-1000

Uma API REST de estoque de componentes eletrônicos feita com **Node.js + Fastify + SQLite**, parte do portfólio de [Kaike Guerlinguer (@M100-ROSE)](https://github.com/M100-ROSE). Depois dos projetos de front-end (React, Vue, Svelte, Astro), este explora o **back-end em Node**: rotas rápidas com Fastify, banco SQLite embutido no próprio Node (`node:sqlite`, sem dependências nativas para compilar) e autenticação JWT.

## O que dá para fazer

- **Login** (`POST /auth/login`) que emite um **JWT HS256** com expiração (8 h). Todas as outras rotas exigem o token (`Authorization: Bearer …`).
- **CRUD completo** de componentes: criar, listar (com filtro por `categoria` e `busca`), ver, atualizar e remover.
- **Movimentar estoque**: `POST /componentes/:id/movimentar` com `delta` positivo (entrada) ou negativo (saída) — nunca deixa a quantidade negativa.
- **Resumo do estoque**: total de itens, unidades e valor em centavos.
- **Estoque mínimo com alerta**: cada componente tem `estoqueMinimo`; quando a quantidade cai a esse nível, ele vem marcado com `baixoEstoque: true`, pode ser filtrado com `?baixo=true` e conta em `itensBaixos` no resumo.
- **Histórico de movimentações**: cada entrada/saída é registrada — `GET /componentes/:id/movimentacoes` lista delta, quantidade resultante e data/hora.
- **Paginação**: `GET /componentes?limite=50&deslocamento=0` retorna `total`, `limite` e `deslocamento` junto da fatia pedida.
- **Resumo por categoria**: `GET /categorias` agrupa itens, unidades, valor e itens baixos por categoria.
- **Exportar CSV**: `GET /componentes/exportar.csv` (aceita `?categoria=` e `?baixo=true`) baixa a planilha com separador `;` e BOM UTF-8, pronta para o Excel.
- **Importação em lote**: `POST /componentes/importar` com `{ componentes: [...] }` (máx. 500 itens) cria os válidos (`201`) e devolve relatório `erros: [{ indice, erro }]` dos pulados.
- Validação de entradas com respostas `400`, não encontrados com `404` e não autorizados com `401`.

Os componentes são os do meu laboratório de robótica: resistores, capacitores, sensores, o ESP32 do drone LITO…

## Novidades

Movimentações de estoque no formato novo `{ id, itemId, tipo, quantidade, motivo, criadoEm }` — com `componenteId`, `delta` (com sinal) e `quantidadeResultante` mantidos por compatibilidade. Todas as rotas abaixo exigem o token JWT (prefixo `/componentes/:id` é o atual do projeto; `/itens/:id` é um alias com o mesmo contrato).

- **Registrar movimentação**: `POST /componentes/:id/movimentacoes` (ou `/itens/:id/movimentacoes`) com `{ tipo: "entrada" | "saida", quantidade: inteiro > 0, motivo? }`. Entrada soma, saída subtrai; retorna `201` com a movimentação criada e o item atualizado (`item`/`componente`). Saída maior que o estoque atual falha com `422` (`"Estoque insuficiente: saída de X unidade(s), mas o estoque atual é de Y."`) e **não** altera saldo nem histórico. Corpo inválido → `400`; item inexistente → `404`.
- **Histórico do item**: `GET /componentes/:id/movimentacoes` (ou `/itens/:id/movimentacoes`) lista da mais recente à mais antiga.
- **Lista global**: `GET /movimentacoes?tipo=entrada|saida&de=AAAA-MM-DD&ate=AAAA-MM-DD` (aceita também data ISO completa; `ate` com data sozinha cobre o dia inteiro). Filtros inválidos → `400`. Aceita ainda `?itemId=`/`?componenteId=`.
- **Resumo mensal**: `GET /resumo/movimentacoes?mes=AAAA-MM` (padrão: mês atual) devolve `entradas`/`saidas` (somas de quantidade), `porTipo` e `porItem`/`principaisItens` (top 10 itens). O `GET /estoque/resumo` também passou a incluir `entradasMes`, `saidasMes` e `movimentacoesMes`.

**Regra de consistência:** o saldo atual é `componentes.quantidade`. Toda movimentação nova atualiza o saldo e grava o histórico na mesma transação, com `quantidadeResultante` = saldo após o lançamento — o saldo nunca fica negativo. O `PUT /componentes/:id` continua podendo editar `quantidade` diretamente (compatibilidade), mas quando ela muda é registrada uma movimentação de ajuste (entrada se aumentou, saída se diminuiu, motivo `"Ajuste manual via PUT"`), então o histórico reflete o saldo atual e as próximas movimentações partem dele. A quantidade inicial informada na criação não gera movimentação (é o saldo inicial). O endpoint legado `POST /componentes/:id/movimentar` com `{ delta }` continua funcionando (e agora aceita `motivo` opcional). Bancos antigos são migrados automaticamente na abertura: `tipo`/`quantidade`/`motivo` são preenchidos a partir do `delta` existente.

```bash
# entrada (201) — corpo da resposta inclui quantidadeResultante e item atualizado
curl -X POST http://localhost:3000/componentes/1/movimentacoes \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d "{\"tipo\":\"entrada\",\"quantidade\":10,\"motivo\":\"Compra do fornecedor\"}"

# saída válida (201) pelo alias /itens
curl -X POST http://localhost:3000/itens/1/movimentacoes \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d "{\"tipo\":\"saida\",\"quantidade\":3,\"motivo\":\"Montagem do drone LITO\"}"

# saída maior que o estoque -> 422, saldo intacto
curl -i -X POST http://localhost:3000/componentes/1/movimentacoes \
  -H "Authorization: Bearer <token>" -H "Content-Type: application/json" \
  -d "{\"tipo\":\"saida\",\"quantidade\":999}"

# histórico do item e lista global com filtros
curl http://localhost:3000/componentes/1/movimentacoes -H "Authorization: Bearer <token>"
curl "http://localhost:3000/movimentacoes?tipo=saida&de=2026-12-01&ate=2026-12-31" -H "Authorization: Bearer <token>"

# resumo do mês (padrão: mês atual)
curl "http://localhost:3000/resumo/movimentacoes?mes=2026-12" -H "Authorization: Bearer <token>"
```

## Tecnologias

- **Node.js 24** + **Fastify 5** (rotas, `preHandler` de autenticação, `inject` nos testes)
- **SQLite** via `node:sqlite` (`DatabaseSync`) — em memória nos testes, arquivo `estoque.db` em produção
- **JWT HS256** implementado com `node:crypto` (`createHmac` + `timingSafeEqual`)
- **node:test** (runner nativo) testando a API inteira via `app.inject()`, sem abrir porta de rede
- **GitHub Actions** (instala, testa e sobe o artifact do projeto a cada push na `main`)

> ⚠️ O hash de senha e o segredo padrão são **demonstração** para estudo. Em produção, use bcrypt/argon2 e defina `SEGREDO_JWT` por variável de ambiente.

## Como rodar

```bash
npm install
npm test        # testes (node:test + app.inject)
npm start       # servidor em http://localhost:3000 (cria estoque.db)
# variáveis: PORT, BANCO_CAMINHO, SEGREDO_JWT
```

Login de demonstração semeado automaticamente: usuário `admin`, senha `m1000senha`.

```bash
curl -X POST http://localhost:3000/auth/login -H "Content-Type: application/json" -d "{\"usuario\":\"admin\",\"senha\":\"m1000senha\"}"
curl http://localhost:3000/componentes -H "Authorization: Bearer <token>"
```

## Estrutura

```
src/
  auth.js     # JWT HS256 (emitir/verificar) + hash de demonstração
  db.js       # schema SQLite + operações de componentes (CRUD, movimentação, resumo)
  app.js      # buildApp(): rotas Fastify + preHandler de autenticação
  server.js   # listen() com porta/banco/segredo via ambiente
test/
  app.test.js          # testes de API com node:test e app.inject()
  movimentacoes.test.js # movimentações (tipo/quantidade), filtros, PUT/resumo e migração
```
