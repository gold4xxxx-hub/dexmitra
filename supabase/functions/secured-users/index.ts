import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2'
import {
  createPublicClient,
  decodeFunctionData,
  fallback,
  getAddress,
  http,
  isAddress,
  verifyMessage,
  type Hex,
} from 'npm:viem@2.57.16'

const bucketName = 'secured-user-ids'
const maxFileSize = 10 * 1024 * 1024
const allowedCoinWeights = {
  gold: new Set(['1', '2', '5', '10', '20', '50', '100']),
  silver: new Set(['40', '80', '200']),
}
const coinUnitPrices = { gold: '18000', silver: '250' } as const
const allowedOrigins = (Deno.env.get('SECURED_USERS_ALLOWED_ORIGINS') ?? '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean)

type Purpose = 'submit' | 'list'

type ApiPayload = {
  action?: string
  wallet?: string
  targetWallet?: string
  recipientName?: string
  transactionHash?: string
  nonce?: string
  signature?: string
  purpose?: string
}

const supabaseUrl = Deno.env.get('SUPABASE_URL')
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
const adminWallet = Deno.env.get('SECURED_USERS_ADMIN_WALLET')?.toLowerCase()
const contractAddress = '0x47be6b78dC569764d474515e177109Ba67D3c123'
const investmentAbi = [{
  type: 'function',
  name: 'invest',
  stateMutability: 'nonpayable',
  inputs: [{ name: 'amount', type: 'uint256' }, { name: 'payToken', type: 'address' }],
  outputs: [],
}] as const
const bscClient = createPublicClient({
  transport: fallback([
    http('https://bsc-dataseed.binance.org/', { retryCount: 0 }),
    http('https://bsc-rpc.publicnode.com', { retryCount: 0 }),
  ]),
})

function responseHeaders(origin: string | null) {
  return {
    'Access-Control-Allow-Origin': origin ?? '*',
    'Access-Control-Allow-Headers': 'apikey, authorization, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Cache-Control': 'no-store',
    'Content-Type': 'application/json',
    'X-Content-Type-Options': 'nosniff',
    'Vary': 'Origin',
  }
}

function jsonResponse(body: object, status: number, origin: string | null) {
  return new Response(JSON.stringify(body), { status, headers: responseHeaders(origin) })
}

function stringValue(value: FormDataEntryValue | string | undefined | null) {
  return typeof value === 'string' ? value.trim() : ''
}

function validDecimal(value: string, precision: number, scale: number) {
  if (!/^(?:\d+|\d*\.\d+)$/.test(value) || !Number.isFinite(Number(value)) || Number(value) <= 0) return false
  const [whole, fraction = ''] = value.split('.')
  const wholeDigits = (whole || '0').replace(/^0+/, '') || '0'
  return wholeDigits.length <= precision - scale && fraction.length <= scale
}

function totalCoinValue(coin: 'gold' | 'silver', quantity: string, weightPerCoinGrams: string) {
  if (!allowedCoinWeights[coin].has(weightPerCoinGrams)) return null
  const unitPrice = coinUnitPrices[coin]
  const [whole, fraction = ''] = unitPrice.split('.')
  const scaledUnitPrice = BigInt(whole || '0') * 1_000_000n + BigInt(fraction.padEnd(6, '0') || '0')
  const total = scaledUnitPrice * BigInt(weightPerCoinGrams) * BigInt(quantity)
  const totalPrice = `${total / 1_000_000n}.${(total % 1_000_000n).toString().padStart(6, '0')}`
  const totalWeightGrams = String(BigInt(weightPerCoinGrams) * BigInt(quantity))
  return validDecimal(totalPrice, 20, 6) && validDecimal(totalWeightGrams, 18, 3)
    ? { unitPrice, totalPrice, totalWeightGrams }
    : null
}

function validPhone(value: string) {
  return /^\+?[0-9\s().-]{5,40}$/.test(value) && (value.match(/\d/g)?.length ?? 0) >= 5
}

function detectFileType(bytes: Uint8Array) {
  if (bytes.length >= 5 && new TextDecoder().decode(bytes.subarray(0, 5)) === '%PDF-') return 'application/pdf'
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte)) return 'image/png'
  if (bytes.length >= 3 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg'
  return null
}

function fileExtension(mimeType: string) {
  if (mimeType === 'application/pdf') return 'pdf'
  if (mimeType === 'image/png') return 'png'
  return 'jpg'
}

function normalizeWallet(value: string) {
  if (!isAddress(value, { strict: false })) return null
  return getAddress(value).toLowerCase()
}

async function authenticate(
  supabase: SupabaseClient,
  wallet: string,
  nonce: string,
  signature: string,
  purpose: Purpose,
) {
  const { data: challenge, error: challengeError } = await supabase
    .from('secured_user_nonces')
    .select('message')
    .eq('wallet_address', wallet)
    .eq('nonce', nonce)
    .eq('purpose', purpose)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()

  if (challengeError) throw new Error('Could not verify the wallet challenge.')
  if (!challenge) return false
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return false

  let validSignature: boolean
  try {
    validSignature = await verifyMessage({
      address: getAddress(wallet),
      message: challenge.message,
      signature: signature as Hex,
    })
  } catch {
    return false
  }
  if (!validSignature) return false

  const { data: consumed, error: consumeError } = await supabase.rpc('consume_secured_user_nonce', {
    p_wallet_address: wallet,
    p_nonce: nonce,
    p_purpose: purpose,
  })
  if (consumeError) throw new Error('Could not consume the wallet challenge.')
  return consumed === true
}

async function createChallenge(
  supabase: SupabaseClient,
  wallet: string,
  purpose: Purpose,
  origin: string,
) {
  if (purpose === 'list' && wallet !== adminWallet) return null

  const { error: cleanupError } = await supabase
    .from('secured_user_nonces')
    .delete()
    .lt('expires_at', new Date().toISOString())
  if (cleanupError) throw new Error('Could not clean up expired wallet challenges.')
  const nonce = crypto.randomUUID()
  const issuedAt = new Date().toISOString()
  const message = [
    'Dexmitra secured-user authorization',
    `Origin: ${origin}`,
    `Action: ${purpose}`,
    `Wallet: ${wallet}`,
    `Nonce: ${nonce}`,
    `Issued At: ${issuedAt}`,
  ].join('\n')
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString()
  const { error } = await supabase.from('secured_user_nonces').insert({
    wallet_address: wallet,
    nonce,
    purpose,
    message,
    expires_at: expiresAt,
  })
  if (error) throw new Error('Could not create a wallet challenge.')
  return { nonce, message }
}

async function handleSubmission(supabase: SupabaseClient, form: FormData) {
  const wallet = normalizeWallet(stringValue(form.get('wallet')))
  const nonce = stringValue(form.get('nonce'))
  const signature = stringValue(form.get('signature'))
  const name = stringValue(form.get('name'))
  const mobileNumber = stringValue(form.get('mobile_number'))
  const aadhaarNumber = stringValue(form.get('aadhaar_number'))
  const address = stringValue(form.get('address'))
  const coinHolding = (coin: 'gold' | 'silver') => {
    const quantity = stringValue(form.get(`${coin}_quantity`))
    const weightPerCoinGrams = stringValue(form.get(`${coin}_weight_per_coin_grams`))
    if (!/^[1-9]\d*$/.test(quantity) || !Number.isSafeInteger(Number(quantity))) return null
    const value = totalCoinValue(coin, quantity, weightPerCoinGrams)
    if (!value) return null
    return { quantity, weightPerCoinGrams, ...value }
  }
  const goldSelected = stringValue(form.get('gold_selected')) === 'true'
  const silverSelected = stringValue(form.get('silver_selected')) === 'true'
  const gold = goldSelected ? coinHolding('gold') : null
  const silver = silverSelected ? coinHolding('silver') : null
  const referrerName = stringValue(form.get('referrer_name'))
  const referrerMobileNumber = stringValue(form.get('referrer_mobile_number'))
  const referrerAddress = normalizeWallet(stringValue(form.get('referrer_address')))
  const aadhaarFront = form.get('aadhaar_front')
  const aadhaarBack = form.get('aadhaar_back')

  if (!wallet || !nonce || !signature) return { error: 'Invalid wallet authorization.', status: 400 }
  if (!name || name.length > 160) return { error: 'Enter a valid user name.', status: 400 }
  if (!validPhone(mobileNumber)) return { error: 'Enter a valid mobile number.', status: 400 }
  if (!/^\d{12}$/.test(aadhaarNumber)) return { error: 'Enter a valid 12-digit Aadhaar number.', status: 400 }
  if (!address || address.length > 500) return { error: 'Enter a valid address.', status: 400 }
  if (!goldSelected && !silverSelected) return { error: 'Select at least one coin type.', status: 400 }
  if ((goldSelected && !gold) || (silverSelected && !silver)) {
    return { error: 'Enter valid quantity, weight, and price for each selected coin type.', status: 400 }
  }
  if (!referrerName || referrerName.length > 160 || !validPhone(referrerMobileNumber) || !referrerAddress) {
    return { error: 'Enter valid upline details.', status: 400 }
  }
  if (!(aadhaarFront instanceof File) || !(aadhaarBack instanceof File) ||
      aadhaarFront.size === 0 || aadhaarBack.size === 0 ||
      aadhaarFront.size > maxFileSize || aadhaarBack.size > maxFileSize) {
    return { error: 'Upload both Aadhaar images, no larger than 10 MB each.', status: 400 }
  }

  if (!await authenticate(supabase, wallet, nonce, signature, 'submit')) {
    return { error: 'Wallet authorization expired or is invalid. Please try again.', status: 401 }
  }

  const frontBytes = new Uint8Array(await aadhaarFront.arrayBuffer())
  const backBytes = new Uint8Array(await aadhaarBack.arrayBuffer())
  const frontMimeType = detectFileType(frontBytes)
  const backMimeType = detectFileType(backBytes)
  if (!frontMimeType || frontMimeType === 'application/pdf' || !backMimeType || backMimeType === 'application/pdf') {
    return { error: 'Aadhaar sides must be valid JPG or PNG images.', status: 400 }
  }

  const { data: previousRecord, error: previousRecordError } = await supabase
    .from('secured_users')
    .select('id_file_path, aadhaar_back_file_path')
    .eq('wallet_address', wallet)
    .maybeSingle()
  if (previousRecordError) return { error: 'Could not load the existing secured-user record.', status: 502 }

  const primaryCoin = gold ?? silver
  if (!primaryCoin) return { error: 'Select and enter valid details for at least one coin type.', status: 400 }
  const primaryAsset = gold ? 'Gold coin' : 'Silver coin'
  const frontFilePath = `${wallet}/${crypto.randomUUID()}.${fileExtension(frontMimeType)}`
  const backFilePath = `${wallet}/${crypto.randomUUID()}.${fileExtension(backMimeType)}`
  const { error: uploadError } = await supabase.storage
    .from(bucketName)
    .upload(frontFilePath, frontBytes, { contentType: frontMimeType, upsert: false })
  if (uploadError) return { error: 'Could not securely upload the Aadhaar front image.', status: 502 }

  const { error: backUploadError } = await supabase.storage
    .from(bucketName)
    .upload(backFilePath, backBytes, { contentType: backMimeType, upsert: false })
  if (backUploadError) {
    const { error: cleanupError } = await supabase.storage.from(bucketName).remove([frontFilePath])
    if (cleanupError) console.error('Could not remove a partial private Aadhaar upload.')
    return { error: 'Could not securely upload both Aadhaar sides.', status: 502 }
  }

  const { data: record, error: insertError } = await supabase
    .from('secured_users')
    .upsert({
      wallet_address: wallet,
      name,
      mobile_number: mobileNumber,
      aadhaar_number: aadhaarNumber,
      address,
      id_file_path: frontFilePath,
      aadhaar_back_file_path: backFilePath,
      security_asset: primaryAsset,
      quantity: Number(primaryCoin.quantity),
      weight_grams: primaryCoin.totalWeightGrams,
      price: primaryCoin.totalPrice,
      gold_quantity: gold ? Number(gold.quantity) : null,
      gold_weight_grams: gold?.totalWeightGrams ?? null,
      gold_weight_per_coin_grams: gold?.weightPerCoinGrams ?? null,
      gold_price: gold?.totalPrice ?? null,
      gold_unit_price: gold?.unitPrice ?? null,
      gold_total_price: gold?.totalPrice ?? null,
      silver_quantity: silver ? Number(silver.quantity) : null,
      silver_weight_grams: silver?.totalWeightGrams ?? null,
      silver_weight_per_coin_grams: silver?.weightPerCoinGrams ?? null,
      silver_price: silver?.totalPrice ?? null,
      silver_unit_price: silver?.unitPrice ?? null,
      silver_total_price: silver?.totalPrice ?? null,
      referrer_name: referrerName,
      referrer_mobile_number: referrerMobileNumber,
      referrer_address: referrerAddress,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'wallet_address' })
    .select('id')
    .single()

  if (insertError || !record) {
    const { error: cleanupError } = await supabase.storage.from(bucketName).remove([frontFilePath, backFilePath])
    if (cleanupError) console.error('Could not remove failed private Aadhaar uploads.')
    return { error: 'Could not save secured-user details.', status: 502 }
  }

  const replacedPaths = [previousRecord?.id_file_path, previousRecord?.aadhaar_back_file_path]
    .filter((path): path is string => Boolean(path) && path !== frontFilePath && path !== backFilePath)
  if (replacedPaths.length > 0) {
    const { error: removeError } = await supabase.storage.from(bucketName).remove(replacedPaths)
    if (removeError) console.error('Could not remove replaced private Aadhaar images.')
  }
  return { id: record.id, status: 200 }
}

async function listRecords(supabase: SupabaseClient, wallet: string, nonce: string, signature: string) {
  if (wallet !== adminWallet) return { error: 'Not authorized to view secured-user records.', status: 403 }
  if (!await authenticate(supabase, wallet, nonce, signature, 'list')) {
    return { error: 'Wallet authorization expired or is invalid. Please try again.', status: 401 }
  }

  const { data, error } = await supabase
    .from('secured_users')
    .select('id, serial_number, wallet_address, name, mobile_number, aadhaar_number, address, id_file_path, aadhaar_back_file_path, security_asset, quantity, weight_grams, price, gold_quantity, gold_weight_grams, gold_weight_per_coin_grams, gold_price, gold_unit_price, gold_total_price, silver_quantity, silver_weight_grams, silver_weight_per_coin_grams, silver_price, silver_unit_price, silver_total_price, referrer_name, referrer_mobile_number, referrer_address, created_at')
    .order('created_at', { ascending: false })
    .limit(200)
  if (error) return { error: 'Could not load secured-user records.', status: 502 }

  const { data: handovers, error: handoverError } = await supabase
    .from('secured_user_coin_handovers')
    .select('wallet_address, authorized_at, authorized_by, gold_quantity, gold_weight_grams, silver_quantity, silver_weight_grams, recipient_name, received_at')
  if (handoverError) return { error: 'Could not load coin handover records.', status: 502 }
  const handoverByWallet = new Map((handovers ?? []).map((handover) => [handover.wallet_address, {
    authorizedAt: handover.authorized_at,
    authorizedBy: handover.authorized_by,
    gold: handover.gold_quantity === null ? null : {
      quantity: String(handover.gold_quantity),
      totalWeightGrams: String(handover.gold_weight_grams),
    },
    silver: handover.silver_quantity === null ? null : {
      quantity: String(handover.silver_quantity),
      totalWeightGrams: String(handover.silver_weight_grams),
    },
    recipientName: handover.recipient_name,
    receivedAt: handover.received_at,
  }]))

  const records = await Promise.all((data ?? []).map(async (record) => {
    const { data: signedFront, error: signedFrontError } = await supabase.storage
      .from(bucketName)
      .createSignedUrl(record.id_file_path, 60)
    if (signedFrontError || !signedFront) throw new Error('Could not create a private Aadhaar-front link.')
    let signedBackUrl: string | null = null
    if (record.aadhaar_back_file_path) {
      const { data: signedBack, error: signedBackError } = await supabase.storage
        .from(bucketName)
        .createSignedUrl(record.aadhaar_back_file_path, 60)
      if (signedBackError || !signedBack) throw new Error('Could not create a private Aadhaar-back link.')
      signedBackUrl = signedBack.signedUrl
    }
    const legacyHolding = {
      quantity: String(record.quantity),
      weightPerCoinGrams: null,
      totalWeightGrams: String(record.weight_grams),
      unitPrice: null,
      totalPrice: String(record.price),
    }
    const gold = record.gold_quantity !== null
      ? {
          quantity: String(record.gold_quantity),
          weightPerCoinGrams: record.gold_weight_per_coin_grams === null ? null : String(record.gold_weight_per_coin_grams),
          totalWeightGrams: String(record.gold_weight_grams),
          unitPrice: record.gold_unit_price === null ? null : String(record.gold_unit_price),
          totalPrice: String(record.gold_total_price ?? record.gold_price),
        }
      : record.security_asset === 'Gold coin' ? legacyHolding : null
    const silver = record.silver_quantity !== null
      ? {
          quantity: String(record.silver_quantity),
          weightPerCoinGrams: record.silver_weight_per_coin_grams === null ? null : String(record.silver_weight_per_coin_grams),
          totalWeightGrams: String(record.silver_weight_grams),
          unitPrice: record.silver_unit_price === null ? null : String(record.silver_unit_price),
          totalPrice: String(record.silver_total_price ?? record.silver_price),
        }
      : record.security_asset === 'Silver coin' ? legacyHolding : null
    return {
      id: record.id,
      serialNumber: String(record.serial_number),
      walletAddress: record.wallet_address,
      name: record.name,
      mobileNumber: record.mobile_number,
      aadhaarNumber: record.aadhaar_number,
      address: record.address,
      idFileName: 'Aadhaar front',
      idFileUrl: signedFront.signedUrl,
      aadhaarBackFileUrl: signedBackUrl,
      gold,
      silver,
      referrerName: record.referrer_name,
      referrerMobileNumber: record.referrer_mobile_number,
      referrerAddress: record.referrer_address,
      createdAt: record.created_at,
      handover: handoverByWallet.get(record.wallet_address) ?? null,
    }
  }))
  return { records, status: 200 }
}

async function recordInvestmentCoinHold(
  supabase: SupabaseClient,
  wallet: string,
  transactionHash: string,
) {
  if (!/^0x[0-9a-fA-F]{64}$/.test(transactionHash)) {
    return { error: 'Enter a valid BNB Smart Chain transaction hash.', status: 400 }
  }

  let transaction
  let receipt
  let investmentBlock
  try {
    if (await bscClient.getChainId() !== 56) {
      return { error: 'Could not verify the investment on BNB Smart Chain.', status: 502 }
    }
    transaction = await bscClient.getTransaction({ hash: transactionHash as Hex })
    receipt = await bscClient.getTransactionReceipt({ hash: transactionHash as Hex })
    investmentBlock = await bscClient.getBlock({ blockNumber: receipt.blockNumber })
  } catch (verificationError) {
    console.error('Investment hold chain verification failed:', verificationError instanceof Error ? verificationError.message : 'Unexpected error')
    return { error: 'Could not verify a confirmed investment transaction on BNB Smart Chain.', status: 502 }
  }

  if (transaction.from.toLowerCase() !== wallet || transaction.to?.toLowerCase() !== contractAddress.toLowerCase()) {
    return { error: 'The transaction does not belong to this wallet and contract.', status: 400 }
  }
  if (receipt.status !== 'success') return { error: 'The investment transaction did not succeed.', status: 400 }
  try {
    decodeFunctionData({ abi: investmentAbi, data: transaction.input })
  } catch {
    return { error: 'The confirmed transaction is not an investment.', status: 400 }
  }

  const { data: user, error: userError } = await supabase
    .from('secured_users')
    .select('wallet_address')
    .eq('wallet_address', wallet)
    .maybeSingle()
  if (userError) return { error: 'Could not find the secured-user coin record.', status: 502 }
  if (!user) return { error: 'A secured-user record is required to place the coin hold.', status: 404 }

  const normalizedHash = transactionHash.toLowerCase()
  const { data: existingHold, error: existingHoldError } = await supabase
    .from('secured_user_investment_coin_holds')
    .select('wallet_address, hold_until')
    .eq('transaction_hash', normalizedHash)
    .maybeSingle()
  if (existingHoldError) return { error: 'Could not check the existing coin hold.', status: 502 }
  if (existingHold) {
    if (existingHold.wallet_address !== wallet) return { error: 'The transaction is already assigned to another wallet.', status: 409 }
    return { holdUntil: existingHold.hold_until, status: 200 }
  }

  const holdUntil = new Date(Number(investmentBlock.timestamp) * 1000 + 30 * 24 * 60 * 60 * 1000).toISOString()
  const { data: hold, error: holdError } = await supabase
    .from('secured_user_investment_coin_holds')
    .insert({
      transaction_hash: normalizedHash,
      wallet_address: wallet,
      hold_until: holdUntil,
    })
    .select('hold_until')
    .single()
  if (holdError || !hold) return { error: 'Could not save the 30-day coin hold.', status: 502 }
  return { holdUntil: hold.hold_until, status: 200 }
}

async function getActiveInvestmentCoinHold(supabase: SupabaseClient, wallet: string) {
  const { data, error } = await supabase
    .from('secured_user_investment_coin_holds')
    .select('hold_until')
    .eq('wallet_address', wallet)
    .gt('hold_until', new Date().toISOString())
    .order('hold_until', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) throw new Error('Could not load the 30-day coin hold.')
  return data?.hold_until ?? null
}

function formatCoinHandover(handover: {
  authorized_at: string
  authorized_by: string
  gold_quantity: number | null
  gold_weight_grams: string | null
  silver_quantity: number | null
  silver_weight_grams: string | null
  recipient_name: string | null
  received_at: string | null
}) {
  return {
    authorizedAt: handover.authorized_at,
    authorizedBy: handover.authorized_by,
    gold: handover.gold_quantity === null ? null : {
      quantity: String(handover.gold_quantity),
      totalWeightGrams: String(handover.gold_weight_grams),
    },
    silver: handover.silver_quantity === null ? null : {
      quantity: String(handover.silver_quantity),
      totalWeightGrams: String(handover.silver_weight_grams),
    },
    recipientName: handover.recipient_name,
    receivedAt: handover.received_at,
  }
}

async function getCoinHandover(supabase: SupabaseClient, wallet: string) {
  const { data, error } = await supabase
    .from('secured_user_coin_handovers')
    .select('authorized_at, authorized_by, gold_quantity, gold_weight_grams, silver_quantity, silver_weight_grams, recipient_name, received_at')
    .eq('wallet_address', wallet)
    .maybeSingle()
  if (error) throw new Error('Could not load the coin handover status.')
  return data ? formatCoinHandover(data) : null
}

async function getCoinHandoverStatus(supabase: SupabaseClient, wallet: string) {
  const { data: user, error: userError } = await supabase
    .from('secured_users')
    .select('wallet_address, security_asset, quantity, weight_grams, gold_quantity, gold_weight_grams, silver_quantity, silver_weight_grams')
    .eq('wallet_address', wallet)
    .maybeSingle()
  if (userError) throw new Error('Could not verify the secured-user record for coin handover.')
  if (!user) return { hasSecuredRecord: false, handover: null }
  return { hasSecuredRecord: true, handover: await getCoinHandover(supabase, wallet) }
}

async function authorizeCoinHandover(
  supabase: SupabaseClient,
  managerWallet: string,
  targetWallet: string,
  nonce: string,
  signature: string,
) {
  if (managerWallet !== adminWallet) return { error: 'Not authorized to approve coin handovers.', status: 403 }
  if (!await authenticate(supabase, managerWallet, nonce, signature, 'list')) {
    return { error: 'Management wallet authorization expired or is invalid. Please try again.', status: 401 }
  }

  const { data: user, error: userError } = await supabase
    .from('secured_users')
    .select('wallet_address')
    .eq('wallet_address', targetWallet)
    .maybeSingle()
  if (userError) return { error: 'Could not verify the secured-user record.', status: 502 }
  if (!user) return { error: 'Secured-user record not found.', status: 404 }

  const goldQuantity = user.gold_quantity ?? (user.security_asset === 'Gold coin' ? user.quantity : null)
  const goldWeightGrams = user.gold_weight_grams ?? (user.security_asset === 'Gold coin' ? user.weight_grams : null)
  const silverQuantity = user.silver_quantity ?? (user.security_asset === 'Silver coin' ? user.quantity : null)
  const silverWeightGrams = user.silver_weight_grams ?? (user.security_asset === 'Silver coin' ? user.weight_grams : null)

  const { data: existing, error: existingError } = await supabase
    .from('secured_user_coin_handovers')
    .select('authorized_at')
    .eq('wallet_address', targetWallet)
    .maybeSingle()
  if (existingError) return { error: 'Could not check the existing coin handover.', status: 502 }
  if (existing) return { error: 'A coin handover has already been authorized for this user.', status: 409 }

  const { data: handover, error: insertError } = await supabase
    .from('secured_user_coin_handovers')
    .insert({
      wallet_address: targetWallet,
      authorized_by: managerWallet,
      gold_quantity: goldQuantity,
      gold_weight_grams: goldWeightGrams,
      silver_quantity: silverQuantity,
      silver_weight_grams: silverWeightGrams,
    })
    .select('authorized_at, authorized_by, gold_quantity, gold_weight_grams, silver_quantity, silver_weight_grams, recipient_name, received_at')
    .single()
  if (insertError || !handover) return { error: 'Could not authorize the coin handover.', status: 502 }
  return { handover: formatCoinHandover(handover), status: 200 }
}

function coinReceiptMessage(
  wallet: string,
  authorizedAt: string,
  recipientName: string,
  gold: { quantity: string; totalWeightGrams: string } | null,
  silver: { quantity: string; totalWeightGrams: string } | null,
) {
  return [
    'Dexmitra coin receipt confirmation',
    `Wallet: ${wallet}`,
    `Management authorized at: ${authorizedAt}`,
    `Gold: ${gold ? `${gold.quantity} coin(s), ${gold.totalWeightGrams} g total` : 'none'}`,
    `Silver: ${silver ? `${silver.quantity} coin(s), ${silver.totalWeightGrams} g total` : 'none'}`,
    `Recipient name: ${recipientName}`,
    'I confirm that I have received the coins registered to this wallet.',
  ].join('\n')
}

async function confirmCoinReceipt(
  supabase: SupabaseClient,
  wallet: string,
  recipientName: string,
  signature: string,
) {
  const containsControlCharacter = Array.from(recipientName).some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
  if (recipientName.length < 2 || recipientName.length > 100 || containsControlCharacter) {
    return { error: 'Enter a recipient name between 2 and 100 characters.', status: 400 }
  }
  if (!/^0x[0-9a-fA-F]{130}$/.test(signature)) return { error: 'A valid wallet signature is required.', status: 400 }

  const { data: current, error: currentError } = await supabase
    .from('secured_user_coin_handovers')
    .select('authorized_at, authorized_by, gold_quantity, gold_weight_grams, silver_quantity, silver_weight_grams, recipient_name, received_at')
    .eq('wallet_address', wallet)
    .maybeSingle()
  if (currentError) return { error: 'Could not load the authorized coin handover.', status: 502 }
  if (!current) return { error: 'Management has not authorized a coin handover for this wallet.', status: 409 }

  let validSignature: boolean
  try {
    validSignature = await verifyMessage({
      address: getAddress(wallet),
      message: coinReceiptMessage(
        wallet,
        current.authorized_at,
        recipientName,
        current.gold_quantity === null ? null : {
          quantity: String(current.gold_quantity),
          totalWeightGrams: String(current.gold_weight_grams),
        },
        current.silver_quantity === null ? null : {
          quantity: String(current.silver_quantity),
          totalWeightGrams: String(current.silver_weight_grams),
        },
      ),
      signature: signature as Hex,
    })
  } catch {
    return { error: 'The receipt confirmation signature is invalid.', status: 401 }
  }
  if (!validSignature) return { error: 'The receipt confirmation signature is invalid.', status: 401 }

  if (current.received_at) {
    if (current.recipient_name === recipientName) return { handover: formatCoinHandover(current), status: 200 }
    return { error: 'Coin receipt has already been confirmed with another name.', status: 409 }
  }

  const { data: updated, error: updateError } = await supabase
    .from('secured_user_coin_handovers')
    .update({ recipient_name: recipientName, received_at: new Date().toISOString() })
    .eq('wallet_address', wallet)
    .is('received_at', null)
    .is('recipient_name', null)
    .select('authorized_at, authorized_by, gold_quantity, gold_weight_grams, silver_quantity, silver_weight_grams, recipient_name, received_at')
    .maybeSingle()
  if (updateError) return { error: 'Could not save the receipt confirmation.', status: 502 }
  if (updated) return { handover: formatCoinHandover(updated), status: 200 }

  const latest = await getCoinHandover(supabase, wallet)
  if (latest?.recipientName === recipientName && latest.receivedAt) return { handover: latest, status: 200 }
  return { error: 'Coin receipt was confirmed in another request.', status: 409 }
}

Deno.serve(async (request) => {
  const origin = request.headers.get('origin')
  if (allowedOrigins.length === 0) {
    return jsonResponse({ error: 'Secured-user allowed origins are not configured.' }, 503, null)
  }
  if (origin && !allowedOrigins.includes(origin)) {
    return jsonResponse({ error: 'Origin is not allowed.' }, 403, null)
  }
  if (request.method === 'OPTIONS') return new Response('ok', { headers: responseHeaders(origin) })
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405, origin)
  if (!supabaseUrl || !serviceRoleKey || !adminWallet || !isAddress(adminWallet, { strict: false })) {
    return jsonResponse({ error: 'Secured-user service is not configured.' }, 503, origin)
  }

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  })

  try {
    const contentType = request.headers.get('content-type') ?? ''
    if (contentType.includes('multipart/form-data')) {
      const form = await request.formData()
      if (stringValue(form.get('action')) !== 'submit') return jsonResponse({ error: 'Unsupported action.' }, 400, origin)
      const result = await handleSubmission(supabase, form)
      const body = 'error' in result ? { error: result.error } : { id: result.id }
      return jsonResponse(body, result.status, origin)
    }

    const payload = await request.json() as ApiPayload
    const wallet = normalizeWallet(payload.wallet ?? '')
    if (!wallet) return jsonResponse({ error: 'Enter a valid wallet address.' }, 400, origin)

    if (payload.action === 'hold_status') {
      const holdUntil = await getActiveInvestmentCoinHold(supabase, wallet)
      return jsonResponse({ holdUntil }, 200, origin)
    }

    if (payload.action === 'handover_status') {
      const status = await getCoinHandoverStatus(supabase, wallet)
      return jsonResponse(status, 200, origin)
    }

    if (payload.action === 'record_investment_hold') {
      const result = await recordInvestmentCoinHold(supabase, wallet, payload.transactionHash ?? '')
      const body = 'error' in result ? { error: result.error } : { holdUntil: result.holdUntil }
      return jsonResponse(body, result.status, origin)
    }

    if (payload.action === 'authorize_handover') {
      const targetWallet = normalizeWallet(payload.targetWallet ?? '')
      if (!targetWallet) return jsonResponse({ error: 'Enter a valid recipient wallet address.' }, 400, origin)
      const result = await authorizeCoinHandover(
        supabase,
        wallet,
        targetWallet,
        payload.nonce ?? '',
        payload.signature ?? '',
      )
      const body = 'error' in result ? { error: result.error } : { handover: result.handover }
      return jsonResponse(body, result.status, origin)
    }

    if (payload.action === 'confirm_coin_receipt') {
      const result = await confirmCoinReceipt(
        supabase,
        wallet,
        stringValue(payload.recipientName),
        payload.signature ?? '',
      )
      const body = 'error' in result ? { error: result.error } : { handover: result.handover }
      return jsonResponse(body, result.status, origin)
    }

    if (payload.action === 'challenge') {
      if (payload.purpose !== 'submit' && payload.purpose !== 'list') return jsonResponse({ error: 'Unsupported challenge purpose.' }, 400, origin)
      const challenge = await createChallenge(supabase, wallet, payload.purpose, origin ?? 'unknown')
      if (!challenge) return jsonResponse({ error: 'Not authorized to view secured-user records.' }, 403, origin)
      return jsonResponse(challenge, 200, origin)
    }

    if (payload.action === 'list') {
      const result = await listRecords(supabase, wallet, payload.nonce ?? '', payload.signature ?? '')
      const body = 'error' in result ? { error: result.error } : { records: result.records }
      return jsonResponse(body, result.status, origin)
    }

    return jsonResponse({ error: 'Unsupported action.' }, 400, origin)
  } catch (error) {
    console.error('Secured-user request failed:', error instanceof Error ? error.message : 'Unexpected error')
    return jsonResponse({ error: 'The secured-user request could not be completed.' }, 500, origin)
  }
})
