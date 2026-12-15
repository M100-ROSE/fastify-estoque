import { buildApp } from './app.js'

const porta = Number(process.env.PORT ?? 3000)
const caminhoBanco = process.env.BANCO_CAMINHO ?? 'estoque.db'
const segredo = process.env.SEGREDO_JWT ?? 'dev-segredo-mude-em-producao'

const app = buildApp({ caminhoBanco, segredo })

try {
  await app.listen({ port: porta, host: '0.0.0.0' })
  console.log(`fastify-estoque ouvindo em http://localhost:${porta} (banco: ${caminhoBanco})`)
} catch (erro) {
  console.error(erro)
  process.exit(1)
}
