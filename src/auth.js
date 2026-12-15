import { createHash, createHmac, timingSafeEqual } from 'node:crypto'

function base64url(texto) {
  return Buffer.from(texto).toString('base64url')
}

/** Hash de demonstração (NÃO usar em produção real — prefira bcrypt/argon2). */
export function hashSenha(usuario, senha) {
  return createHash('sha256').update(`${usuario}:${senha}`).digest('hex')
}

function assinar(dados, segredo) {
  return createHmac('sha256', segredo).update(dados).digest('base64url')
}

/** Emite um JWT HS256 com expiração (padrão: 8 horas). */
export function emitirToken(payload, segredo, expiraSegundos = 8 * 60 * 60) {
  const cabecalho = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))
  const agora = Math.floor(Date.now() / 1000)
  const corpo = base64url(
    JSON.stringify({ ...payload, iat: agora, exp: agora + expiraSegundos }),
  )
  const assinatura = assinar(`${cabecalho}.${corpo}`, segredo)
  return `${cabecalho}.${corpo}.${assinatura}`
}

/** Verifica assinatura e expiração. Retorna o payload ou null se inválido. */
export function verificarToken(token, segredo) {
  if (typeof token !== 'string') return null
  const partes = token.split('.')
  if (partes.length !== 3) return null
  const [cabecalho, corpo, assinatura] = partes
  const esperada = assinar(`${cabecalho}.${corpo}`, segredo)
  const recebidaBuf = Buffer.from(assinatura)
  const esperadaBuf = Buffer.from(esperada)
  if (recebidaBuf.length !== esperadaBuf.length || !timingSafeEqual(recebidaBuf, esperadaBuf)) {
    return null
  }
  try {
    const payload = JSON.parse(Buffer.from(corpo, 'base64url').toString('utf8'))
    if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null
    return payload
  } catch {
    return null
  }
}
