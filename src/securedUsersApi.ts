import type { Address } from 'viem'

export type SecuredUserCoinHolding = {
  quantity: string
  weightPerCoinGrams: string | null
  totalWeightGrams: string
  unitPrice: string | null
  totalPrice: string
}

export type SecuredUserCoinHandover = {
  authorizedAt: string
  authorizedBy: string
  gold: { quantity: string; totalWeightGrams: string } | null
  silver: { quantity: string; totalWeightGrams: string } | null
  recipientName: string | null
  receivedAt: string | null
}

export type SecuredUserCoinSubmission = {
  quantity: string
  weightPerCoinGrams: string
}

export type SecuredUserRecord = {
  id: string
  serialNumber: string
  walletAddress: string
  name: string | null
  mobileNumber: string
  aadhaarNumber: string | null
  address: string | null
  idFileName: string
  idFileUrl: string
  aadhaarBackFileUrl: string | null
  gold: SecuredUserCoinHolding | null
  silver: SecuredUserCoinHolding | null
  referrerName: string
  referrerMobileNumber: string
  referrerAddress: string
  createdAt: string
  handover: SecuredUserCoinHandover | null
}

export type SecuredUserSubmission = {
  walletAddress: Address
  name: string
  mobileNumber: string
  aadhaarNumber: string
  address: string
  aadhaarFront: File
  aadhaarBack: File
  gold: SecuredUserCoinSubmission | null
  silver: SecuredUserCoinSubmission | null
  referrerName: string
  referrerMobileNumber: string
  referrerAddress: Address
}

type Challenge = {
  nonce: string
  message: string
}

function objectValue(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Secured-user API returned an invalid response.')
  }
  return value as Record<string, unknown>
}

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL?.replace(/\/+$/, '')
const publishableKey = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY

export const securedUsersApiConfigured = Boolean(supabaseUrl && publishableKey)

async function invoke(body: BodyInit, isJson: boolean): Promise<unknown> {
  if (!supabaseUrl || !publishableKey) {
    throw new Error('Secured-user storage is not configured. Set the Supabase URL and publishable key.')
  }

  const headers = new Headers({
    apikey: publishableKey,
    Authorization: `Bearer ${publishableKey}`,
  })
  if (isJson) headers.set('Content-Type', 'application/json')

  const response = await fetch(`${supabaseUrl}/functions/v1/secured-users`, {
    method: 'POST',
    headers,
    body,
  })
  const responseText = await response.text()
  let payload: unknown
  try {
    payload = JSON.parse(responseText) as unknown
  } catch {
    throw new Error(`Secured-user API returned an invalid response (${response.status}).`)
  }
  if (!response.ok) {
    const body = typeof payload === 'object' && payload !== null ? payload : {}
    const error = 'error' in body && typeof body.error === 'string' ? body.error : ''
    throw new Error(error || `Secured-user API failed (${response.status}).`)
  }
  return payload
}

export async function requestSecuredUserChallenge(wallet: Address, purpose: 'submit' | 'list'): Promise<Challenge> {
  const payload = objectValue(await invoke(JSON.stringify({ action: 'challenge', wallet, purpose }), true))
  if (typeof payload.nonce !== 'string' || typeof payload.message !== 'string') {
    throw new Error('Secured-user API returned an invalid wallet challenge.')
  }
  return { nonce: payload.nonce, message: payload.message }
}

export async function recordSecuredUserInvestmentHold(
  wallet: Address,
  transactionHash: `0x${string}`,
): Promise<{ holdUntil: string }> {
  const payload = objectValue(await invoke(JSON.stringify({
    action: 'record_investment_hold',
    wallet,
    transactionHash,
  }), true))
  if (typeof payload.holdUntil !== 'string') {
    throw new Error('Secured-user API did not return the coin hold expiration.')
  }
  return { holdUntil: payload.holdUntil }
}

export async function getSecuredUserInvestmentHold(wallet: Address): Promise<{ holdUntil: string | null }> {
  const payload = objectValue(await invoke(JSON.stringify({ action: 'hold_status', wallet }), true))
  if (payload.holdUntil !== null && typeof payload.holdUntil !== 'string') {
    throw new Error('Secured-user API returned an invalid coin hold status.')
  }
  return { holdUntil: payload.holdUntil }
}

function parseCoinHandover(value: unknown): SecuredUserCoinHandover | null {
  if (value === null) return null
  const handover = objectValue(value)
  const parseHandoverCoin = (field: string) => {
    const coin = handover[field]
    if (coin === null) return null
    const parsedCoin = objectValue(coin)
    if (typeof parsedCoin.quantity !== 'string' || typeof parsedCoin.totalWeightGrams !== 'string') {
      throw new Error('Secured-user API returned invalid coin handover details.')
    }
    return { quantity: parsedCoin.quantity, totalWeightGrams: parsedCoin.totalWeightGrams }
  }
  if (
    typeof handover.authorizedAt !== 'string' ||
    typeof handover.authorizedBy !== 'string' ||
    (handover.recipientName !== null && typeof handover.recipientName !== 'string') ||
    (handover.receivedAt !== null && typeof handover.receivedAt !== 'string')
  ) {
    throw new Error('Secured-user API returned an invalid coin handover.')
  }
  return {
    authorizedAt: handover.authorizedAt,
    authorizedBy: handover.authorizedBy,
    gold: parseHandoverCoin('gold'),
    silver: parseHandoverCoin('silver'),
    recipientName: handover.recipientName,
    receivedAt: handover.receivedAt,
  }
}

export async function getSecuredUserCoinHandover(wallet: Address): Promise<{
  hasSecuredRecord: boolean
  handover: SecuredUserCoinHandover | null
}> {
  const payload = objectValue(await invoke(JSON.stringify({ action: 'handover_status', wallet }), true))
  if (typeof payload.hasSecuredRecord !== 'boolean') {
    throw new Error('Secured-user API returned an invalid coin handover status.')
  }
  return {
    hasSecuredRecord: payload.hasSecuredRecord,
    handover: parseCoinHandover(payload.handover),
  }
}

export async function authorizeSecuredUserCoinHandover(
  managerWallet: Address,
  targetWallet: string,
  auth: { nonce: string; signature: `0x${string}` },
): Promise<SecuredUserCoinHandover> {
  const payload = objectValue(await invoke(JSON.stringify({
    action: 'authorize_handover',
    wallet: managerWallet,
    targetWallet,
    ...auth,
  }), true))
  const handover = parseCoinHandover(payload.handover)
  if (!handover) throw new Error('Secured-user API did not return the management authorization.')
  return handover
}

export async function confirmSecuredUserCoinReceipt(
  wallet: Address,
  recipientName: string,
  signature: `0x${string}`,
): Promise<SecuredUserCoinHandover> {
  const payload = objectValue(await invoke(JSON.stringify({
    action: 'confirm_coin_receipt',
    wallet,
    recipientName,
    signature,
  }), true))
  const handover = parseCoinHandover(payload.handover)
  if (!handover) throw new Error('Secured-user API did not return the receipt confirmation.')
  return handover
}

export async function submitSecuredUserRecord(
  submission: SecuredUserSubmission,
  auth: { nonce: string; signature: `0x${string}` },
): Promise<{ id: string }> {
  const body = new FormData()
  body.set('action', 'submit')
  body.set('wallet', submission.walletAddress)
  body.set('nonce', auth.nonce)
  body.set('signature', auth.signature)
  body.set('name', submission.name)
  body.set('mobile_number', submission.mobileNumber)
  body.set('aadhaar_number', submission.aadhaarNumber)
  body.set('address', submission.address)
  body.set('aadhaar_front', submission.aadhaarFront)
  body.set('aadhaar_back', submission.aadhaarBack)
  for (const [coin, holding] of [['gold', submission.gold], ['silver', submission.silver]] as const) {
    body.set(`${coin}_selected`, String(Boolean(holding)))
    if (holding) {
      body.set(`${coin}_quantity`, holding.quantity)
      body.set(`${coin}_weight_per_coin_grams`, holding.weightPerCoinGrams)
    }
  }
  body.set('referrer_name', submission.referrerName)
  body.set('referrer_mobile_number', submission.referrerMobileNumber)
  body.set('referrer_address', submission.referrerAddress)
  const payload = objectValue(await invoke(body, false))
  if (typeof payload.id !== 'string') throw new Error('Secured-user API did not return a record ID.')
  return { id: payload.id }
}

function parseSecuredUserRecord(value: unknown): SecuredUserRecord {
  const record = objectValue(value)
  const stringField = (field: string) => {
    const fieldValue = record[field]
    if (typeof fieldValue !== 'string') throw new Error('Secured-user API returned an invalid record.')
    return fieldValue
  }
  const nullableStringField = (field: string) => {
    const fieldValue = record[field]
    if (fieldValue !== null && typeof fieldValue !== 'string') {
      throw new Error('Secured-user API returned an invalid record.')
    }
    return fieldValue
  }
  const coinHolding = (field: string): SecuredUserCoinHolding | null => {
    const holding = record[field]
    if (holding === null) return null
    const parsed = objectValue(holding)
    if (
      typeof parsed.quantity !== 'string' ||
      (parsed.weightPerCoinGrams !== null && typeof parsed.weightPerCoinGrams !== 'string') ||
      typeof parsed.totalWeightGrams !== 'string' ||
      (parsed.unitPrice !== null && typeof parsed.unitPrice !== 'string') ||
      typeof parsed.totalPrice !== 'string'
    ) {
      throw new Error('Secured-user API returned an invalid coin holding.')
    }
    return {
      quantity: parsed.quantity,
      weightPerCoinGrams: parsed.weightPerCoinGrams,
      totalWeightGrams: parsed.totalWeightGrams,
      unitPrice: parsed.unitPrice,
      totalPrice: parsed.totalPrice,
    }
  }
  return {
    id: stringField('id'),
    serialNumber: stringField('serialNumber'),
    walletAddress: stringField('walletAddress'),
    name: nullableStringField('name'),
    mobileNumber: stringField('mobileNumber'),
    aadhaarNumber: nullableStringField('aadhaarNumber'),
    address: nullableStringField('address'),
    idFileName: stringField('idFileName'),
    idFileUrl: stringField('idFileUrl'),
    aadhaarBackFileUrl: nullableStringField('aadhaarBackFileUrl'),
    gold: coinHolding('gold'),
    silver: coinHolding('silver'),
    referrerName: stringField('referrerName'),
    referrerMobileNumber: stringField('referrerMobileNumber'),
    referrerAddress: stringField('referrerAddress'),
    createdAt: stringField('createdAt'),
    handover: parseCoinHandover(record.handover),
  }
}

export async function listSecuredUserRecords(
  wallet: Address,
  auth: { nonce: string; signature: `0x${string}` },
): Promise<{ records: SecuredUserRecord[] }> {
  const payload = objectValue(await invoke(JSON.stringify({ action: 'list', wallet, ...auth }), true))
  if (!Array.isArray(payload.records)) throw new Error('Secured-user API returned an invalid records list.')
  return { records: payload.records.map(parseSecuredUserRecord) }
}
