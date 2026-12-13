import { useEffect, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  BadgeAlert,
  Check,
  ChevronDown,
  CircleHelp,
  ExternalLink,
  Landmark,
  LoaderCircle,
  RefreshCw,
  ShieldAlert,
  Wallet,
} from 'lucide-react'
import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  formatUnits,
  getAddress,
  http,
  isAddress,
  parseUnits,
  type Address,
} from 'viem'
import { bsc } from 'viem/chains'
import { contractAbi, erc20Abi, ADMIN_WALLET_ADDRESS, CONTRACT_ADDRESS, PAYMENT_TOKENS } from './contract'
import {
  authorizeSecuredUserCoinHandover,
  confirmSecuredUserCoinReceipt,
  getSecuredUserCoinHandover,
  getSecuredUserInvestmentHold,
  listSecuredUserRecords,
  recordSecuredUserInvestmentHold,
  requestSecuredUserChallenge,
  securedUsersApiConfigured,
  submitSecuredUserRecord,
  type SecuredUserCoinHandover,
  type SecuredUserRecord,
} from './securedUsersApi'
import { VipContractPanel } from './VipContractPanel'
import './dashboard.css'

type EthereumProvider = {
  request: (args: { method: string; params?: unknown[] }) => Promise<unknown>
  on?: (event: string, listener: (...args: unknown[]) => void) => void
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void
}

declare global {
  interface Window {
    ethereum?: EthereumProvider
  }
}

type UserSummary = {
  referrer: Address
  joinedAt: bigint
  plan: number
  registered: boolean
  blocked: boolean
  directCount: bigint
  totalInvested: bigint
  activeInvested: bigint
  totalEarned: bigint
  capEarned: bigint
  withdrawable: bigint
  lastWithdraw: bigint
  nextWithdrawAt: bigint
  directEarned: bigint
  levelEarned: bigint
  totalWithdrawn: bigint
  totalReinvested: bigint
  totalReinvestFees: bigint
  lastWithdrawAmount: bigint
  lastReinvestAmount: bigint
  lastReinvestAt: bigint
  incomeCap: bigint
  remainingToEarn: bigint
  activeInvestments: bigint
  pendingRoi: bigint
}

type Investment = {
  amount: bigint
  cap: bigint
  earned: bigint
  otherEarned: bigint
  startedAt: bigint
  lastAccrued: bigint
  active: boolean
  reinvest: boolean
}

type ContractTerms = {
  minInvest: bigint
  maxInvest: bigint
  registrationFee: bigint
  multiplierBps: readonly bigint[]
  roiBps: readonly bigint[]
  minDirects: readonly bigint[]
  paused: boolean
  plans: readonly number[]
  unit: bigint
}

type Action = 'register' | 'invest' | 'withdraw' | 'reinvest' | 'upgrade'
const ZERO_REFERRER = '0x0000000000000000000000000000000000000000' as Address
const COIN_WEIGHT_OPTIONS = {
  gold: [1, 2, 5, 10, 20, 50, 100],
  silver: [40, 80, 200],
} as const
const COIN_UNIT_PRICES = { gold: '18000', silver: '250' } as const

const publicClient = createPublicClient({
  chain: bsc,
  batch: { multicall: true },
  transport: fallback([
    http('https://bsc-dataseed.binance.org/', { retryCount: 0 }),
    http('https://bsc-rpc.publicnode.com', { retryCount: 0 }),
    http(undefined, { retryCount: 0 }),
  ]),
})

function shortAddress(address: string) {
  return `${address.slice(0, 6)}...${address.slice(-4)}`
}

function prettyAmount(value: bigint | undefined, decimals: number) {
  if (value === undefined) return '--'
  const [integer, fraction = ''] = formatUnits(value, decimals).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const trimmedFraction = fraction.slice(0, 4).replace(/0+$/, '')
  return trimmedFraction ? `${grouped}.${trimmedFraction}` : grouped
}

function formatCooldown(seconds: number) {
  if (seconds <= 0) return 'Ready'
  const d = Math.floor(seconds / 86400)
  const h = Math.floor((seconds % 86400) / 3600)
  const m = Math.floor((seconds % 3600) / 60)
  const s = seconds % 60
  const parts: string[] = []
  if (d > 0) parts.push(`${d}d`)
  if (h > 0 || d > 0) parts.push(`${h}h`)
  if (m > 0 || h > 0 || d > 0) parts.push(`${m}m`)
  parts.push(`${s}s`)
  return parts.join(' ')
}

function isWithdrawalDateAllowed(date = new Date()) {
  return date.getUTCDate() === 1
}

function readableError(error: unknown) {
  if (error instanceof Error) {
    const message = error.message
    if (message.includes('User rejected')) return 'Transaction was rejected in your wallet.'
    return message.split('\n')[0].slice(0, 180)
  }
  return 'The request could not be completed.'
}

function adminField(values: Record<string, FormDataEntryValue>, name: string) {
  const value = values[name]
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`Enter a value for ${name}.`)
  return value.trim()
}

function totalCoinValue(coin: 'gold' | 'silver', quantity: string, weightPerCoinGrams: string, unitPrice: string) {
  if (!/^[1-9]\d*$/.test(quantity) || !Number.isSafeInteger(Number(quantity))) return ''
  if (!COIN_WEIGHT_OPTIONS[coin].some((weight) => String(weight) === weightPerCoinGrams)) return ''
  if (!/^(?:\d+|\d*\.\d{1,6})$/.test(unitPrice)) return ''

  const [whole, fraction = ''] = unitPrice.split('.')
  const scaledUnitPrice = BigInt(whole || '0') * 1_000_000n + BigInt(fraction.padEnd(6, '0') || '0')
  const total = scaledUnitPrice * BigInt(weightPerCoinGrams) * BigInt(quantity)
  return `${total / 1_000_000n}.${(total % 1_000_000n).toString().padStart(6, '0')}`
}

/* Animated counter: counts from 0 to target over ~1.2s with ease-out */
function formatJoinedAt(ts: bigint) {
  return new Date(Number(ts) * 1000).toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  })
}

function formatCounter(value: number, decimals: number) {
  const [integer, fraction = ''] = value.toFixed(Math.min(decimals, 4)).split('.')
  const grouped = integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const trimmedFraction = fraction.replace(/0+$/, '')
  return trimmedFraction ? `${grouped}.${trimmedFraction}` : grouped
}

type CounterProps = { target: bigint | null; decimals: number }
function Counter({ target, decimals }: CounterProps) {
  const [displayValue, setDisplayValue] = useState(0)
  useEffect(() => {
    const start = 0
    const end = target ? Number(target) / Number(10n ** BigInt(decimals)) : 0
    const startTime = performance.now()
    const duration = 1200
    let rafId: number
    const loop = (time: number) => {
      const elapsed = time - startTime
      const progress = Math.min(elapsed / duration, 1)
      const ease = 1 - Math.pow(1 - progress, 3)
      setDisplayValue(start + (end - start) * ease)
      if (progress < 1) rafId = requestAnimationFrame(loop)
    }
    rafId = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(rafId)
  }, [target, decimals])
  return <span className="tabular-nums">{formatCounter(displayValue, decimals)}</span>
}

/* Skeleton loader for metric values */
function Skeleton({ width = 80 }: { width?: number }) {
  return <span className="skeleton" style={{ width: `${width}px` }} />
}

function formatCoinHandoverHoldings(handover: SecuredUserCoinHandover) {
  return [
    handover.gold ? `Gold: ${handover.gold.quantity} coin(s), ${handover.gold.totalWeightGrams} g` : null,
    handover.silver ? `Silver: ${handover.silver.quantity} coin(s), ${handover.silver.totalWeightGrams} g` : null,
  ].filter((holding): holding is string => holding !== null).join(' · ')
}

function App() {
  const [account, setAccount] = useState<Address | null>(null)
  const [summary, setSummary] = useState<UserSummary | null>(null)
  const [investments, setInvestments] = useState<Investment[]>([])
  const [terms, setTerms] = useState<ContractTerms | null>(null)
  const [contractOwner, setContractOwner] = useState<Address | null>(null)
  const [pendingContractOwner, setPendingContractOwner] = useState<Address | null>(null)
  const [ownerLookupError, setOwnerLookupError] = useState('')
  const [adminTokenAddress, setAdminTokenAddress] = useState('')
  const [adminTokenAllowed, setAdminTokenAllowed] = useState('true')
  const [adminUserAddress, setAdminUserAddress] = useState('')
  const [adminUserBlocked, setAdminUserBlocked] = useState('true')
  const [adminPlan, setAdminPlan] = useState('0')
  const [adminRoiRate, setAdminRoiRate] = useState('')
  const [adminPlanMultiplier, setAdminPlanMultiplier] = useState('')
  const [adminUpgradeDirects, setAdminUpgradeDirects] = useState('')
  const [adminBusy, setAdminBusy] = useState(false)
  const [adminPage, setAdminPage] = useState<'dashboard' | 'secured-users'>('dashboard')
  const [vipPanelOpen, setVipPanelOpen] = useState(false)
  const [securedUsers, setSecuredUsers] = useState<SecuredUserRecord[]>([])
  const [securedUsersLoading, setSecuredUsersLoading] = useState(false)
  const [securedUsersRefresh, setSecuredUsersRefresh] = useState(0)
  const [securedUserBlockedStatus, setSecuredUserBlockedStatus] = useState<Record<string, boolean | null>>({})
  const [securedUserBlockedError, setSecuredUserBlockedError] = useState('')
  const [securedUserAccessBusyWallet, setSecuredUserAccessBusyWallet] = useState<string | null>(null)
  const [securedUserNotice, setSecuredUserNotice] = useState('')
  const [securedUserSaveBusy, setSecuredUserSaveBusy] = useState(false)
  const [securedUserRecordId, setSecuredUserRecordId] = useState<string | null>(null)
  const [securedUserRecordWallet, setSecuredUserRecordWallet] = useState<Address | null>(null)
  const [securedUserError, setSecuredUserError] = useState('')
  const [securedUserFormValid, setSecuredUserFormValid] = useState(false)
  const [handoverBusyWallet, setHandoverBusyWallet] = useState<string | null>(null)
  const [coinHoldUntil, setCoinHoldUntil] = useState<{ wallet: Address; holdUntil: string | null } | null>(null)
  const [coinHoldError, setCoinHoldError] = useState<{ wallet: Address; message: string } | null>(null)
  const [pendingCoinHold, setPendingCoinHold] = useState<{ wallet: Address; transactionHash: `0x${string}` } | null>(null)
  const [coinHoldRetryBusy, setCoinHoldRetryBusy] = useState(false)
  const [coinHandoverStatus, setCoinHandoverStatus] = useState<{
    wallet: Address
    hasSecuredRecord: boolean | null
    handover: SecuredUserCoinHandover | null
    error: string | null
  } | null>(null)
  const [recipientName, setRecipientName] = useState('')
  const [coinReceiptBusy, setCoinReceiptBusy] = useState(false)
  const [selectedSecurityAssets, setSelectedSecurityAssets] = useState({ gold: true, silver: false })
  const [coinQuantities, setCoinQuantities] = useState({ gold: '', silver: '' })
  const [coinWeights, setCoinWeights] = useState({ gold: '', silver: '' })
  const [tokenAddress, setTokenAddress] = useState<string>(() => {
    const savedToken = localStorage.getItem('dexmitra-token')
    return PAYMENT_TOKENS.find((token) => token.address.toLowerCase() === savedToken?.toLowerCase())?.address ?? PAYMENT_TOKENS[0].address
  })
  const [tokenSymbol, setTokenSymbol] = useState<string>(PAYMENT_TOKENS[0].symbol)
  const [tokenDecimals, setTokenDecimals] = useState(18)
  const [tokenAllowed, setTokenAllowed] = useState<boolean | null>(null)
  const [contractUsdtBalance, setContractUsdtBalance] = useState<bigint | null>(null)
  const [contractGcBalance, setContractGcBalance] = useState<bigint | null>(null)
  const [levelBusiness, setLevelBusiness] = useState<bigint[]>([])
  const [levelEarned, setLevelEarned] = useState<bigint[]>([])
  const [levelPercentages, setLevelPercentages] = useState<bigint[]>([])
  const [action, setAction] = useState<Action>('register')
  const [amount, setAmount] = useState('')
  const [referrer, setReferrer] = useState('')
  const [referrerMode, setReferrerMode] = useState<'manual' | 'root'>('manual')
  const [plan, setPlan] = useState('0')
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [txHash, setTxHash] = useState('')
  const [chartTab, setChartTab] = useState<'breakdown' | 'timeline'>('breakdown')
  const [copiedLink, setCopiedLink] = useState(false)
  const [withdrawCooldownRemaining, setWithdrawCooldownRemaining] = useState(0)
  const [withdrawalDateAllowed, setWithdrawalDateAllowed] = useState(() => isWithdrawalDateAllowed())
  useEffect(() => {
    localStorage.setItem('dexmitra-token', tokenAddress)
  }, [tokenAddress])

  useEffect(() => {
    let active = true
    if (!account || !securedUsersApiConfigured) return

    void getSecuredUserInvestmentHold(account)
      .then(({ holdUntil }) => {
        if (active) setCoinHoldUntil({ wallet: account, holdUntil })
      })
      .catch((holdError) => {
        if (active) setCoinHoldError({ wallet: account, message: readableError(holdError) })
      })
    return () => { active = false }
  }, [account])

  useEffect(() => {
    let active = true
    if (!account || !securedUsersApiConfigured) return

    void getSecuredUserCoinHandover(account)
      .then(({ hasSecuredRecord, handover }) => {
        if (active) setCoinHandoverStatus({ wallet: account, hasSecuredRecord, handover, error: null })
      })
      .catch((handoverError) => {
        if (active) setCoinHandoverStatus({ wallet: account, hasSecuredRecord: null, handover: null, error: readableError(handoverError) })
      })
    return () => { active = false }
  }, [account, refreshVersion])

  useEffect(() => {
    let active = true
    const load = async () => {
      setLoading(true)
      setError('')
      try {
        const code = await publicClient.getBytecode({ address: CONTRACT_ADDRESS })
        if (!code) throw new Error('No contract bytecode was found at this address on BNB Smart Chain.')

        const [minInvest, maxInvest, registrationFee, config, paused, plan2x, plan3x, plan25x, unit] = await Promise.all([
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'minInvest' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'maxInvest' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'registrationFee' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getPlanConfig' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'paused' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'PLAN_2X' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'PLAN_3X' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'PLAN_25X' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'UNIT' }),
        ])
        if (!active) return
        setTerms({ minInvest, maxInvest, registrationFee, multiplierBps: config[0], roiBps: config[1], minDirects: config[2], paused, plans: [plan2x, plan3x, plan25x], unit })
        setPlan((current) => current === '0' ? String(plan2x) : current)

        if (account) {
          const [user, page] = await Promise.all([
            publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getUserSummary', args: [account] }),
            publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getInvestmentsPaginated', args: [account, 0n, 50n] }),
          ])
          if (!active) return
          setSummary(user as unknown as UserSummary)
          setInvestments(page as unknown as Investment[])
        } else {
          setSummary(null)
          setInvestments([])
        }
      } catch (loadError) {
        if (active) setError(readableError(loadError))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [account, refreshVersion])

  useEffect(() => {
    let active = true
    const loadOwner = async () => {
      setContractOwner(null)
      setOwnerLookupError('')
      if (!account) return
      try {
        const [owner, pendingOwner] = await Promise.all([
          publicClient.readContract({
            address: CONTRACT_ADDRESS,
            abi: contractAbi,
            functionName: 'owner',
          }),
          publicClient.readContract({
            address: CONTRACT_ADDRESS,
            abi: contractAbi,
            functionName: 'pendingOwner',
          }),
        ])
        if (active) {
          setContractOwner(owner)
          setPendingContractOwner(pendingOwner)
        }
      } catch (ownerError) {
        if (active) {
          setContractOwner(null)
          setPendingContractOwner(null)
          setOwnerLookupError(`Could not verify contract ownership: ${readableError(ownerError)}`)
        }
      }
    }
    void loadOwner()
    return () => { active = false }
  }, [account, refreshVersion])

  useEffect(() => {
    let active = true
    const loadToken = async () => {
      if (!isAddress(tokenAddress)) {
        setTokenAllowed(null)
        return
      }
      try {
        const token = getAddress(tokenAddress)
        const [symbol, decimals, allowed] = await Promise.all([
          publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'symbol' }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'tokenDecimals', args: [token] }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'allowedToken', args: [token] }),
        ])
        if (!active) return
        setTokenSymbol(symbol)
        setTokenDecimals(Number(decimals))
        setTokenAllowed(allowed)
      } catch {
        if (active) {
          setTokenSymbol('TOKEN')
          setTokenAllowed(false)
        }
      }
    }
    void loadToken()
    return () => { active = false }
  }, [tokenAddress, refreshVersion])

  useEffect(() => {
    const USDT_ADDR = '0x55d398326f99059ff775485246999027b3197955' as Address
    const GC_ADDR = '0x5C0D286F3812Da7f6bd766b7AAdadC7059938de8' as Address
    const balAbi = [{ type: 'function', name: 'balanceOf', stateMutability: 'view', inputs: [{ name: 'a', type: 'address' }], outputs: [{ name: '', type: 'uint256' }] }] as const
    let active = true
    const load = async () => {
      try {
        const [usdt, gc] = await Promise.all([
          publicClient.readContract({ address: USDT_ADDR, abi: balAbi, functionName: 'balanceOf', args: [CONTRACT_ADDRESS] }),
          publicClient.readContract({ address: GC_ADDR, abi: balAbi, functionName: 'balanceOf', args: [CONTRACT_ADDRESS] }),
        ])
        if (!active) return
        setContractUsdtBalance(usdt as unknown as bigint)
        setContractGcBalance(gc as unknown as bigint)
      } catch {
        if (active) {
          setContractUsdtBalance(null)
          setContractGcBalance(null)
        }
      }
    }
    void load()
    return () => { active = false }
  }, [refreshVersion])

  useEffect(() => {
    if (!account) {
      const timer = setTimeout(() => {
        setLevelBusiness([])
        setLevelEarned([])
        setLevelPercentages([])
      }, 0)
      return () => clearTimeout(timer)
    }
    let active = true
    const load = async () => {
      try {
        const [business, earned, pcts] = await Promise.all([
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getLevelBusiness', args: [account] }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getLevelEarned', args: [account] }),
          publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getLevelPercentages' }),
        ])
        if (!active) return
        setLevelBusiness(Array.from(business as unknown as bigint[]))
        setLevelEarned(Array.from(earned as unknown as bigint[]))
        setLevelPercentages(Array.from(pcts as unknown as bigint[]))
      } catch {
        if (active) {
          setLevelBusiness([])
          setLevelEarned([])
          setLevelPercentages([])
        }
      }
    }
    void load()
    return () => { active = false }
  }, [account, refreshVersion])

  useEffect(() => {
    const provider = window.ethereum
    if (!provider?.on) return
    const handleAccounts = (...accounts: unknown[]) => {
      const next = accounts[0] as string[] | undefined
      setAccount(next?.[0] && isAddress(next[0]) ? getAddress(next[0]) : null)
    }
    provider.on('accountsChanged', handleAccounts)
    return () => provider.removeListener?.('accountsChanged', handleAccounts)
  }, [])

  // Withdrawal cooldown countdown ticker
  useEffect(() => {
    if (!summary?.nextWithdrawAt) {
      const timer = setTimeout(() => setWithdrawCooldownRemaining(0), 0)
      return () => clearTimeout(timer)
    }
    const target = Number(summary.nextWithdrawAt)
    const update = () => {
      const now = Math.floor(Date.now() / 1000)
      const remaining = Math.max(0, target - now)
      setWithdrawCooldownRemaining(remaining)
    }
    update()
    const interval = setInterval(update, 1000)
    return () => clearInterval(interval)
  }, [summary?.nextWithdrawAt])

  useEffect(() => {
    const update = () => setWithdrawalDateAllowed(isWithdrawalDateAllowed())
    update()
    const interval = setInterval(update, 60_000)
    return () => clearInterval(interval)
  }, [])

  // Scroll-reveal: observe all .reveal-on-scroll elements
  useEffect(() => {
    if (loading) return
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible')
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.1, rootMargin: '0px 0px -30px 0px' }
    )
    const timer = setTimeout(() => {
      const targets = document.querySelectorAll('.reveal-on-scroll:not(.is-visible)')
      targets.forEach((el) => {
        const rect = el.getBoundingClientRect()
        if (rect.top < window.innerHeight + 200 && rect.bottom > -200) {
          el.classList.add('is-visible')
        } else {
          observer.observe(el)
        }
      })
    }, 500)
    return () => { clearTimeout(timer); observer.disconnect() }
  }, [loading, investments.length])

  async function connectWallet() {
    setError('')
    try {
      const provider = window.ethereum
      if (!provider) throw new Error('Install a browser wallet such as MetaMask to connect.')
      const chainId = BigInt(await provider.request({ method: 'eth_chainId' }) as string)
      if (chainId !== BigInt(bsc.id)) {
        try {
          await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x38' }] })
        } catch (switchError) {
          if ((switchError as { code?: number }).code !== 4902) throw switchError
          await provider.request({ method: 'wallet_addEthereumChain', params: [{ chainId: '0x38', chainName: 'BNB Smart Chain', nativeCurrency: { name: 'BNB', symbol: 'BNB', decimals: 18 }, rpcUrls: ['https://bsc-dataseed.binance.org/'], blockExplorerUrls: ['https://bscscan.com'] }] })
        }
      }
      const accounts = await provider.request({ method: 'eth_requestAccounts' }) as string[]
      if (!accounts[0] || !isAddress(accounts[0])) throw new Error('The wallet did not return a valid address.')
      setAccount(getAddress(accounts[0]))
    } catch (connectError) {
      setError(readableError(connectError))
    }
  }

  async function walletClient() {
    const provider = window.ethereum
    if (!provider || !account) throw new Error('Connect a wallet before sending a transaction.')
    return createWalletClient({ account, chain: bsc, transport: custom(provider as never) })
  }

  async function signSecuredUserRequest(purpose: 'submit' | 'list') {
    if (!account) throw new Error('Connect a wallet first.')
    const challenge = await requestSecuredUserChallenge(account, purpose)
    const client = await walletClient()
    const signature = await client.signMessage({ message: challenge.message })
    return { nonce: challenge.nonce, signature }
  }

  async function authorizeCoinHandover(targetWallet: string) {
    if (!account) return
    setHandoverBusyWallet(targetWallet)
    setSecuredUserError('')
    setSecuredUsersLoading(true)
    try {
      if (!securedUsersApiConfigured) throw new Error('Supabase storage is not configured.')
      const auth = await signSecuredUserRequest('list')
      await authorizeSecuredUserCoinHandover(account, targetWallet, auth)
      setSecuredUsersRefresh((version) => version + 1)
    } catch (authorizationError) {
      setSecuredUserError(readableError(authorizationError))
      setSecuredUsersLoading(false)
    } finally {
      setHandoverBusyWallet(null)
    }
  }

  async function setSecuredUserHold(targetWallet: string, blocked: boolean) {
    if (!account || !isContractOwner) {
      setSecuredUserError('Connect the current contract owner wallet to change user access.')
      return
    }

    setSecuredUserAccessBusyWallet(targetWallet)
    setSecuredUserError('')
    setSecuredUserBlockedError('')
    setSecuredUserNotice('')
    try {
      const client = await walletClient()
      const hash = await client.writeContract({
        address: CONTRACT_ADDRESS,
        abi: contractAbi,
        functionName: 'setBlocked',
        args: [getAddress(targetWallet), blocked],
      })
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new Error('The access change transaction failed on BNB Smart Chain.')

      setSecuredUserBlockedStatus((current) => ({
        ...current,
        [targetWallet.toLowerCase()]: blocked,
      }))
      const record = securedUsers.find((item) => item.walletAddress.toLowerCase() === targetWallet.toLowerCase())
      setSecuredUserNotice(`${record?.name || shortAddress(targetWallet)} is ${blocked ? 'held' : 'unheld'}. This status applies to contract actions and app coin trading.`)
    } catch (accessError) {
      setSecuredUserError(readableError(accessError))
    } finally {
      setSecuredUserAccessBusyWallet(null)
    }
  }

  async function submitCoinReceipt(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!account) return
    const activeStatus = coinHandoverStatus?.wallet.toLowerCase() === account.toLowerCase()
      ? coinHandoverStatus
      : null
    const handover = activeStatus?.handover
    const name = recipientName.trim()
    if (!handover) {
      setCoinHandoverStatus({ wallet: account, hasSecuredRecord: true, handover: null, error: 'Management has not authorized a coin handover for this wallet.' })
      return
    }
    if (name.length < 2 || name.length > 100) {
      setCoinHandoverStatus({ wallet: account, hasSecuredRecord: true, handover, error: 'Enter your name using 2 to 100 characters.' })
      return
    }

    setCoinReceiptBusy(true)
    setCoinHandoverStatus({ wallet: account, hasSecuredRecord: true, handover, error: null })
    try {
      const message = [
        'Dexmitra coin receipt confirmation',
        `Wallet: ${account.toLowerCase()}`,
        `Management authorized at: ${handover.authorizedAt}`,
        `Gold: ${handover.gold ? `${handover.gold.quantity} coin(s), ${handover.gold.totalWeightGrams} g total` : 'none'}`,
        `Silver: ${handover.silver ? `${handover.silver.quantity} coin(s), ${handover.silver.totalWeightGrams} g total` : 'none'}`,
        `Recipient name: ${name}`,
        'I confirm that I have received the coins registered to this wallet.',
      ].join('\n')
      const client = await walletClient()
      const signature = await client.signMessage({ message })
      const confirmedHandover = await confirmSecuredUserCoinReceipt(account, name, signature)
      setCoinHandoverStatus({ wallet: account, hasSecuredRecord: true, handover: confirmedHandover, error: null })
      setRecipientName('')
    } catch (receiptError) {
      setCoinHandoverStatus({ wallet: account, hasSecuredRecord: true, handover, error: readableError(receiptError) })
    } finally {
      setCoinReceiptBusy(false)
    }
  }

  async function saveSecuredUserDetails(form: HTMLFormElement) {
    if (!account) throw new Error('Connect your wallet first.')
    if (!securedUsersApiConfigured) throw new Error('Supabase storage is not configured.')

    const values = new FormData(form)
    const value = (name: string) => {
      const field = values.get(name)
      if (typeof field !== 'string' || !field.trim()) throw new Error(`Enter ${name}.`)
      return field.trim()
    }

    const name = value('2x name')
    const mobileNumber = value('2x mobile number')
    const aadhaarNumber = value('2x Aadhaar number')
    const address = value('2x address')
    const aadhaarFront = values.get('2x Aadhaar front')
    const aadhaarBack = values.get('2x Aadhaar back')
    const referrerName = value('2x referrer name')
    const referrerMobileNumber = value('2x referrer mobile number')
    const coinHolding = (coin: 'gold' | 'silver') => {
      if (values.get(`2x ${coin} selected`) !== 'on') return null
      const quantity = value(`2x ${coin} quantity`)
      const weightPerCoinGrams = value(`2x ${coin} weight per coin`)
      const unitPrice = COIN_UNIT_PRICES[coin]
      if (!totalCoinValue(coin, quantity, weightPerCoinGrams, unitPrice)) {
        throw new Error(`Enter a valid ${coin} quantity and per-coin weight.`)
      }
      return {
        quantity,
        weightPerCoinGrams,
      }
    }
    const gold = coinHolding('gold')
    const silver = coinHolding('silver')
    const validPhone = (phone: string) => /^\+?[0-9\s().-]{5,40}$/.test(phone) && (phone.match(/\d/g)?.length ?? 0) >= 5
    if (!validPhone(mobileNumber) || !validPhone(referrerMobileNumber)) {
      throw new Error('Enter valid user and upline mobile numbers.')
    }
    if (!/^\d{12}$/.test(aadhaarNumber)) {
      throw new Error('Enter a valid 12-digit Aadhaar number.')
    }
    if (!(aadhaarFront instanceof File) || !(aadhaarBack instanceof File)) {
      throw new Error('Upload both sides of the Aadhaar card.')
    }
    const validAadhaarImage = (file: File) =>
      file.size > 0 && file.size <= 10 * 1024 * 1024 && ['image/jpeg', 'image/png'].includes(file.type)
    if (!validAadhaarImage(aadhaarFront) || !validAadhaarImage(aadhaarBack)) {
      throw new Error('Aadhaar images must be JPG or PNG files no larger than 10 MB each.')
    }
    if (!gold && !silver) throw new Error('Select at least one coin type.')
    if (!isAddress(referrer)) throw new Error('Enter a valid referrer address before saving.')

    const auth = await signSecuredUserRequest('submit')
    const record = await submitSecuredUserRecord({
      walletAddress: account,
      name,
      mobileNumber,
      aadhaarNumber,
      address,
      aadhaarFront,
      aadhaarBack,
      gold,
      silver,
      referrerName,
      referrerMobileNumber,
      referrerAddress: getAddress(referrer),
    }, auth)

    setSecuredUserRecordId(record.id)
    setSecuredUserRecordWallet(account)
    setSecuredUserFormValid(true)
    setSecuredUserError('')
  }

  async function approveToken(spenderAmount: bigint) {
    if (!account || !isAddress(tokenAddress)) throw new Error('Enter a valid payment-token address first.')
    if (tokenAllowed !== true) throw new Error('This token is not confirmed as allowed by the contract.')
    const token = getAddress(tokenAddress)
    const current = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account, CONTRACT_ADDRESS] })
    if (current >= spenderAmount) return
    const client = await walletClient()
    const approvalHash = await client.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [CONTRACT_ADDRESS, spenderAmount] })
    setTxHash(approvalHash)
    setNotice('Approval submitted. Waiting for confirmation...')
    await publicClient.waitForTransactionReceipt({ hash: approvalHash })
  }

  async function submitAction(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setNotice('')
    setTxHash('')
    let transactionConfirmed = false
    let requiresCoinHold = false
    let confirmedHash: `0x${string}` | null = null
    try {
      if (!account) throw new Error('Connect your wallet first.')
      if (!terms || terms.paused) throw new Error('Contract actions are currently unavailable.')
      if (action === 'withdraw' && !isWithdrawalDateAllowed()) {
        throw new Error('Withdrawals are available only on the first day of each UTC month.')
      }
      requiresCoinHold = action === 'invest' && summary?.plan === terms.plans[0]
      if (action === 'register' && summary?.registered) throw new Error('This wallet is already registered.')
      if (action === 'register' && Number(plan) === terms.plans[0] &&
        (!securedUserRecordId || securedUserRecordWallet?.toLowerCase() !== account.toLowerCase())) {
        throw new Error('Save secured-user details for this wallet before registering for the 2x plan.')
      }
      const client = await walletClient()
      const token = isAddress(tokenAddress) ? getAddress(tokenAddress) : null
      let hash: `0x${string}`

      if (action === 'register') {
        if (!token || !isAddress(referrer)) throw new Error('Enter a valid payment token and referrer address.')
        const referrerAddress = getAddress(referrer)
        if (referrerAddress !== '0x0000000000000000000000000000000000000000') {
          const referrerSummary = await publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'getUserSummary', args: [referrerAddress] }) as unknown as UserSummary
          if (!referrerSummary.registered) throw new Error('Referrer is not registered. Use 0x0...0 for the first/root registration, or an already-registered account.')
        }
        await approveToken(terms.registrationFee / tokenScale)
        hash = await client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'register', args: [getAddress(referrer), Number(plan), token] })
      } else if (action === 'invest') {
        if (!token || !amount) throw new Error('Enter an amount and a valid payment token.')
        const value = parseUnits(amount, tokenDecimals)
        const minInvest = minimumInvestment / tokenScale
        const maxInvest = maximumInvestment / tokenScale
        if (minInvest > maxInvest) throw new Error('The contract investment limits do not overlap the app’s 100–100,000-unit range.')
        if (value < minInvest || value > maxInvest) throw new Error(`Amount must be between ${prettyAmount(minInvest, tokenDecimals)} and ${prettyAmount(maxInvest, tokenDecimals)} ${tokenSymbol}.`)
        await approveToken(value)
        hash = await client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'invest', args: [parseUnits(amount, 18), token] })
      } else if (action === 'withdraw') {
        if (!token || !amount) throw new Error('Enter an amount and a valid payment token.')
        hash = await client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'withdraw', args: [token, parseUnits(amount, tokenDecimals)] })
      } else if (action === 'reinvest') {
        if (!amount) throw new Error('Enter an amount to reinvest.')
        hash = await client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'reinvest', args: [parseUnits(amount, 18)] })
      } else {
        hash = await client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'upgradePlan', args: [Number(plan)] })
      }

      setTxHash(hash)
      setNotice('Transaction submitted. Waiting for BNB Smart Chain confirmation...')
      const receipt = await publicClient.waitForTransactionReceipt({ hash })
      if (receipt.status !== 'success') throw new Error('The transaction was not successful.')
      transactionConfirmed = true
      confirmedHash = hash
      if (requiresCoinHold) {
        setPendingCoinHold({ wallet: account, transactionHash: hash })
        const { holdUntil } = await recordSecuredUserInvestmentHold(account, hash)
        setCoinHoldUntil({ wallet: account, holdUntil })
        setCoinHoldError(null)
        setPendingCoinHold(null)
        setNotice(`Investment confirmed. Gold and silver coin trading are locked until ${new Date(holdUntil).toLocaleString()}.`)
      } else {
        setNotice('Transaction confirmed.')
      }
      setAmount('')
      setRefreshVersion((version) => version + 1)
    } catch (actionError) {
      if (transactionConfirmed && requiresCoinHold && confirmedHash && account) {
        setPendingCoinHold({ wallet: account, transactionHash: confirmedHash })
      }
      setError(transactionConfirmed && requiresCoinHold
        ? `Investment succeeded, but its 30-day coin hold could not be recorded. ${readableError(actionError)}`
        : readableError(actionError))
    } finally {
      setBusy(false)
    }
  }

  async function retryInvestmentCoinHold() {
    if (!account || !pendingCoinHold || pendingCoinHold.wallet.toLowerCase() !== account.toLowerCase()) return
    setCoinHoldRetryBusy(true)
    setError('')
    try {
      const { holdUntil } = await recordSecuredUserInvestmentHold(account, pendingCoinHold.transactionHash)
      setCoinHoldUntil({ wallet: account, holdUntil })
      setCoinHoldError(null)
      setPendingCoinHold(null)
      setNotice(`Gold and silver coin trading are locked until ${new Date(holdUntil).toLocaleString()}.`)
    } catch (retryError) {
      setError(`The investment is confirmed, but its 30-day coin hold is still not recorded. ${readableError(retryError)}`)
    } finally {
      setCoinHoldRetryBusy(false)
    }
  }

  async function submitAdminAction(
    event: React.FormEvent<HTMLFormElement>,
    write: (
      client: Awaited<ReturnType<typeof walletClient>>,
      values: Record<string, FormDataEntryValue>,
    ) => Promise<`0x${string}`>,
    permission: 'owner' | 'pendingOwner' = 'owner',
  ) {
    event.preventDefault()
    const values = Object.fromEntries(new FormData(event.currentTarget).entries())
    setAdminBusy(true)
    setError('')
    setNotice('')
    setTxHash('')
    try {
      if (!account) throw new Error('Connect an admin wallet before sending a transaction.')
      const expectedAdmin = permission === 'owner' ? contractOwner : pendingContractOwner
      if (!expectedAdmin || account.toLowerCase() !== expectedAdmin.toLowerCase()) {
        throw new Error(permission === 'owner'
          ? 'Connect the contract’s current owner wallet to use this control.'
          : 'Connect the pending owner wallet to accept ownership.')
      }
      const client = await walletClient()
      const hash = await write(client, values)
      setTxHash(hash)
      setNotice('Admin transaction submitted. Waiting for BNB Smart Chain confirmation...')
      await publicClient.waitForTransactionReceipt({ hash })
      setNotice('Admin transaction confirmed.')
      setRefreshVersion((version) => version + 1)
    } catch (adminError) {
      setError(readableError(adminError))
    } finally {
      setAdminBusy(false)
    }
  }

  const planNames: Record<number, string> = { 0: '2x', 2: '3x', 1: '2.5x' }
  const eligiblePlans = terms ? terms.plans.filter((id) => id === 0 || id === 1) : [0, 1]
  const plan3xId = terms?.plans.find((id) => id === 2) ?? 2
  const upgradeDirectsNeeded = terms ? Number(terms.minDirects[plan3xId] ?? 10n) : 10
  const userPlan = summary?.plan
  const is2x = userPlan === 0
  const is25x = userPlan === 1
  const is3x = userPlan === 2
  const directs = Number(summary?.directCount ?? 0n)
  const upgradeReady = is25x && directs >= upgradeDirectsNeeded
  const planRows = [...eligiblePlans]
  const unitDecimals = terms?.unit.toString().length ? terms.unit.toString().length - 1 : 18
  const tokenScale = 10n ** BigInt(Math.max(0, 18 - tokenDecimals))
  const appMinimumInvestment = 100n * (terms?.unit ?? 10n ** 18n)
  const appMaximumInvestment = 100_000n * (terms?.unit ?? 10n ** 18n)
  const minimumInvestment = terms
    ? terms.minInvest > appMinimumInvestment
      ? terms.minInvest
      : appMinimumInvestment
    : appMinimumInvestment
  const maximumInvestment = terms
    ? terms.maxInvest < appMaximumInvestment
      ? terms.maxInvest
      : appMaximumInvestment
    : appMaximumInvestment
  const selectedTab = (next: Action) => {
    setAction(next)
    setNotice('')
    setError('')
    setSecuredUserFormValid(false)
    setSecuredUserRecordId(null)
    setSecuredUserRecordWallet(null)
    if (next === 'withdraw' && tokenAddress.toLowerCase() === '0x5c0d286f3812da7f6bd766b7aadadc7059938de8') {
      setTokenAddress(PAYMENT_TOKENS[0].address)
    }
  }
  const requiresSecuredUserDetails = action === 'register' && Boolean(terms && Number(plan) === terms.plans[0])
  const submitDisabled =
    busy ||
    !account ||
    loading ||
    Boolean(terms?.paused) ||
    (action === 'register' && Boolean(summary?.registered)) ||
    (requiresSecuredUserDetails && (!securedUserFormValid || !securedUserRecordId || securedUserRecordWallet?.toLowerCase() !== account?.toLowerCase())) ||
    (action === 'upgrade' && !upgradeReady) ||
    (action === 'withdraw' && (withdrawCooldownRemaining > 0 || !withdrawalDateAllowed))
  const isConfiguredAdmin = Boolean(account && account.toLowerCase() === ADMIN_WALLET_ADDRESS.toLowerCase())
  const isContractOwner = Boolean(account && contractOwner && account.toLowerCase() === contractOwner.toLowerCase())
  const isPendingContractOwner = Boolean(account && pendingContractOwner && account.toLowerCase() === pendingContractOwner.toLowerCase())
  const currentCoinHandoverStatus = account && coinHandoverStatus?.wallet.toLowerCase() === account.toLowerCase()
    ? coinHandoverStatus
    : null
  const canConfirmCoinHandover = Boolean(account && (
    (terms && summary?.plan === terms.plans[0]) ||
    currentCoinHandoverStatus?.hasSecuredRecord ||
    currentCoinHandoverStatus?.error
  ))

  useEffect(() => {
    if (adminPage !== 'secured-users' || !isContractOwner || !account) return
    let active = true

    void (async () => {
      try {
        if (!securedUsersApiConfigured) throw new Error('Configure the Supabase URL and publishable key to load secured users.')
        const challenge = await requestSecuredUserChallenge(account, 'list')
        const provider = window.ethereum
        if (!provider) throw new Error('Connect a browser wallet to sign the admin request.')
        const client = createWalletClient({ account, chain: bsc, transport: custom(provider as never) })
        const signature = await client.signMessage({ message: challenge.message })
        const result = await listSecuredUserRecords(account, { nonce: challenge.nonce, signature })
        if (active) setSecuredUsers(result.records)
      } catch (loadError) {
        if (active) setSecuredUserError(readableError(loadError))
      } finally {
        if (active) setSecuredUsersLoading(false)
      }
    })()

    return () => { active = false }
  }, [adminPage, account, isContractOwner, securedUsersRefresh])

  useEffect(() => {
    if (adminPage !== 'secured-users' || !isContractOwner || securedUsers.length === 0) return
    let active = true

    void (async () => {
      const statuses: Record<string, boolean | null> = {}
      try {
        for (let offset = 0; offset < securedUsers.length; offset += 20) {
          const batch = securedUsers.slice(offset, offset + 20)
          const results = await publicClient.multicall({
            contracts: batch.map((record) => ({
              address: CONTRACT_ADDRESS,
              abi: contractAbi,
              functionName: 'getUserSummary' as const,
              args: [getAddress(record.walletAddress)] as const,
            })),
            allowFailure: true,
          })
          results.forEach((result, index) => {
            const wallet = batch[index].walletAddress.toLowerCase()
            statuses[wallet] = result.status === 'success'
              ? result.result.blocked
              : null
          })
        }
        if (active) {
          setSecuredUserBlockedStatus((current) => ({ ...current, ...statuses }))
          setSecuredUserBlockedError('')
        }
      } catch (accessError) {
        if (active) {
          for (const record of securedUsers) statuses[record.walletAddress.toLowerCase()] = null
          setSecuredUserBlockedStatus((current) => ({ ...current, ...statuses }))
          setSecuredUserBlockedError(`Could not load on-chain user access status: ${readableError(accessError)}`)
        }
      }
    })()

    return () => { active = false }
  }, [adminPage, isContractOwner, securedUsers])

  return (
    <div className="app-shell">
      <header className="topbar">
        <a className="brand" href="#top" aria-label="Dexmitra dashboard">
          <span className="brand-mark"><Landmark size={16} strokeWidth={2} /></span>
          <span>dexmitra<span className="brand-period">.</span></span>
        </a>
        <div className="topbar-right">
          <div className="topbar-actions">
            <button
              className="admin-page-button"
              type="button"
              aria-label="VIP"
              aria-pressed={vipPanelOpen}
              onClick={() => {
                setAdminPage('dashboard')
                setVipPanelOpen((open) => !open)
              }}
            >
              VIP
            </button>
            {isContractOwner && (
              <button
                className="admin-page-button"
                type="button"
                onClick={() => {
                  const openingRecords = adminPage !== 'secured-users'
                  if (openingRecords) {
                    setSecuredUsersLoading(true)
                    setSecuredUserError('')
                  }
                  setAdminPage(openingRecords ? 'secured-users' : 'dashboard')
                  setVipPanelOpen(false)
                }}
              >
                {adminPage === 'secured-users' ? 'Dashboard' : 'Special user'}
              </button>
            )}
          </div>
          <a className="network-pill" href="https://bscscan.com" target="_blank" rel="noreferrer">
            <span className="network-dot" /> BNB Chain <ExternalLink size={12} />
          </a>
          {account ? (
            <button className="wallet-button connected" type="button" onClick={() => setAccount(null)} title="Disconnect wallet">
              <span className="wallet-dot" />{shortAddress(account)}<ChevronDown size={12} />
            </button>
          ) : (
            <button className="wallet-button" type="button" onClick={() => void connectWallet()}><Wallet size={14} /> Connect wallet</button>
          )}
        </div>
      </header>

      {isContractOwner && adminPage === 'secured-users' ? (
        <main className="main-content secured-users-page">
          <div className="page-heading">
            <div>
              <p className="eyebrow">2X PLAN · ADMIN ONLY</p>
              <h1>Secured users</h1>
              <p className="subheading">Stored security records for users on the 2x plan.</p>
            </div>
            <button
              className="icon-button refresh-button"
              type="button"
              onClick={() => {
                setSecuredUsersLoading(true)
                setSecuredUserError('')
                setSecuredUsersRefresh((version) => version + 1)
              }}
              aria-label="Refresh secured-user records"
              title="Refresh"
            >
              <RefreshCw size={15} />
            </button>
          </div>

          <div className="secured-users-warning" role="note">
            <ShieldAlert size={16} />
            <span>Records are held in a private bucket. Access requires a signature from the current contract owner; ID links expire after one minute.</span>
          </div>

          {securedUserError && <p className="admin-error" role="alert">{securedUserError}</p>}
          {securedUserBlockedError && <p className="admin-error" role="alert">{securedUserBlockedError}</p>}
          {securedUserNotice && <p className="admin-notice" role="status">{securedUserNotice}</p>}
          {securedUsersLoading ? (
            <p className="secured-user-empty">Loading secured-user records…</p>
          ) : securedUsers.length === 0 ? (
            <p className="secured-user-empty">No secured-user records found.</p>
          ) : (
            <section className="secured-user-records" aria-label="Stored secured-user records">
              {securedUsers.map((record) => (
                <article className="secured-user-record" key={record.id}>
                  <div className="secured-user-record-heading">
                    <strong>S. No. {record.serialNumber} · {record.name || record.walletAddress}</strong>
                    <span>2x plan</span>
                  </div>
                  <dl className="secured-user-details">
                    <div><dt>Wallet</dt><dd>{record.walletAddress}</dd></div>
                    <div><dt>Name</dt><dd>{record.name || '—'}</dd></div>
                    <div><dt>Mobile</dt><dd>{record.mobileNumber}</dd></div>
                    <div><dt>Aadhaar no.</dt><dd>{record.aadhaarNumber || '—'}</dd></div>
                    <div><dt>Address</dt><dd>{record.address || '—'}</dd></div>
                    <div><dt>Aadhaar front</dt><dd><a href={record.idFileUrl} target="_blank" rel="noreferrer">View front <ExternalLink size={12} /></a></dd></div>
                    <div><dt>Aadhaar back</dt><dd>{record.aadhaarBackFileUrl ? <a href={record.aadhaarBackFileUrl} target="_blank" rel="noreferrer">View back <ExternalLink size={12} /></a> : '—'}</dd></div>
                    <div>
                      <dt>Security</dt>
                      <dd>
                        {record.gold && <div>Gold coin: {record.gold.weightPerCoinGrams === null ? `${record.gold.totalWeightGrams} g total` : `${record.gold.quantity} × ${record.gold.weightPerCoinGrams} g/coin`} · ₹{record.gold.unitPrice ?? '—'}/g · Total ₹{record.gold.totalPrice}</div>}
                        {record.silver && <div>Silver coin: {record.silver.weightPerCoinGrams === null ? `${record.silver.totalWeightGrams} g total` : `${record.silver.quantity} × ${record.silver.weightPerCoinGrams} g/coin`} · ₹{record.silver.unitPrice ?? '—'}/g · Total ₹{record.silver.totalPrice}</div>}
                      </dd>
                    </div>
                    <div>
                      <dt>Coin handover</dt>
                      <dd>
                        {!record.handover
                          ? 'Awaiting management authorization'
                          : record.handover.receivedAt
                            ? `Received by ${record.handover.recipientName} on ${new Date(record.handover.receivedAt).toLocaleString()}`
                            : `Authorized by ${record.handover.authorizedBy} on ${new Date(record.handover.authorizedAt).toLocaleString()}`}
                      </dd>
                    </div>
                    {record.handover && (
                      <div><dt>Authorized coins</dt><dd>{formatCoinHandoverHoldings(record.handover)}</dd></div>
                    )}
                    <div><dt>Upline</dt><dd>{record.referrerName}<br />{record.referrerMobileNumber}<br />{record.referrerAddress}</dd></div>
                    <div><dt>Added</dt><dd>{new Date(record.createdAt).toLocaleString()}</dd></div>
                  </dl>
                  <div className="secured-user-access">
                    <p>
                      Contract and app trading access:{' '}
                      {securedUserBlockedStatus[record.walletAddress.toLowerCase()] === true
                        ? 'Held'
                        : securedUserBlockedStatus[record.walletAddress.toLowerCase()] === false
                          ? 'Active'
                          : securedUserBlockedStatus[record.walletAddress.toLowerCase()] === null
                            ? 'Status unavailable'
                            : 'Checking…'}
                    </p>
                    <div className="secured-user-access-actions">
                      <button
                        className="submit-button"
                        type="button"
                        disabled={Boolean(securedUserAccessBusyWallet) || securedUserBlockedStatus[record.walletAddress.toLowerCase()] === true}
                        onClick={() => void setSecuredUserHold(record.walletAddress, true)}
                      >
                        {securedUserAccessBusyWallet?.toLowerCase() === record.walletAddress.toLowerCase() ? 'Updating…' : 'Hold user'}
                      </button>
                      <button
                        className="submit-button"
                        type="button"
                        disabled={Boolean(securedUserAccessBusyWallet) || securedUserBlockedStatus[record.walletAddress.toLowerCase()] === false}
                        onClick={() => void setSecuredUserHold(record.walletAddress, false)}
                      >
                        {securedUserAccessBusyWallet?.toLowerCase() === record.walletAddress.toLowerCase() ? 'Updating…' : 'Unhold user'}
                      </button>
                    </div>
                  </div>
                  <div className="coin-handover-admin">
                    <p>You may authorize one combined handover of this user's registered coins at any time. This does not cancel the 30-day trading hold.</p>
                    <button
                      className="submit-button"
                      type="button"
                      disabled={Boolean(record.handover) || Boolean(handoverBusyWallet)}
                      onClick={() => void authorizeCoinHandover(record.walletAddress)}
                    >
                      {handoverBusyWallet?.toLowerCase() === record.walletAddress.toLowerCase()
                        ? 'Authorizing handover…'
                        : record.handover
                          ? 'Handover authorized'
                          : 'Authorize combined handover'}
                    </button>
                  </div>
                </article>
              ))}
            </section>
          )}
        </main>
      ) : vipPanelOpen ? (
      <main id="top" className="main-content">
        <div className="vip-dashboard-panel">
          <VipContractPanel
            account={account}
            isAdmin={isConfiguredAdmin || isContractOwner}
            contractBalance={{
              address: CONTRACT_ADDRESS,
              usdt: prettyAmount(contractUsdtBalance ?? undefined, 18),
              gc: prettyAmount(contractGcBalance ?? undefined, 6),
            }}
          />
        </div>
      </main>
      ) : (
      <main id="top" className="main-content">
        <div className="page-heading">
          <div>
            <p className="eyebrow">ACCOUNT CONSOLE <span>·</span> BSC MAINNET</p>
            <h1>Dashboard</h1>
            <p className="subheading">A direct view of your account and the contract state.</p>
          </div>
          <button className="icon-button refresh-button" type="button" onClick={() => setRefreshVersion((version) => version + 1)} aria-label="Refresh contract data" title="Refresh">
            <RefreshCw size={15} />
          </button>
        </div>

        <section className="contract-strip reveal-on-scroll" aria-label="Contract address">
          <span className="contract-label">Contract</span>
          <code>{CONTRACT_ADDRESS}</code>
          <a href={`https://bscscan.com/address/${CONTRACT_ADDRESS}`} target="_blank" rel="noreferrer" aria-label="Open contract on BscScan"><ExternalLink size={13} /></a>
          <span className="contract-balance"><span className="contract-label">Balance</span> USDT {prettyAmount(contractUsdtBalance ?? undefined, 18)} · GC {prettyAmount(contractGcBalance ?? undefined, 6)}</span>
          <span className={`status-chip ${terms?.paused ? 'is-paused' : 'is-live'}`}><span />{terms?.paused ? 'Paused' : 'Contract active'}</span>
        </section>

        {account && summary && (
          <div className="member-since">
            <span className="member-since-label">Member since</span>
            <span className="member-since-value">{formatJoinedAt(summary.joinedAt)}</span>
          </div>
        )}

        {error && <div className="feedback error-feedback" role="alert"><BadgeAlert size={16} /><span>{error}</span><button type="button" onClick={() => setError('')} aria-label="Dismiss"><span aria-hidden="true">×</span></button></div>}
        {notice && <div className="feedback success-feedback" role="status"><Check size={16} /><span>{notice} {txHash && <a href={`https://bscscan.com/tx/${txHash}`} target="_blank" rel="noreferrer">View transaction <ExternalLink size={12} /></a>}</span></div>}

        {account && (isConfiguredAdmin || isContractOwner || isPendingContractOwner) && (
          <section className="data-section admin-section" aria-label="Contract administration">
            <div className="section-heading">
              <div>
                <p className="eyebrow">OWNER-ONLY CONTROLS</p>
                <h2>Contract administration</h2>
              </div>
              <span className={`status-chip ${isContractOwner ? 'is-live' : 'is-paused'}`}>
                <span />{isContractOwner ? 'Owner wallet verified' : isPendingContractOwner ? 'Pending owner' : 'Owner verification required'}
              </span>
            </div>
            {isContractOwner ? (
              <>
                <p className="admin-owner">Connected owner: <code>{contractOwner}</code> · Configured admin: <code>{ADMIN_WALLET_ADDRESS}</code></p>
                <p className="admin-warning"><ShieldAlert size={14} /> Changes are on-chain and irreversible. Contract owner checks remain authoritative.</p>
                <form className="admin-card admin-form admin-pause-card" onSubmit={(event) => void submitAdminAction(event, (client) => client.writeContract({
                  address: CONTRACT_ADDRESS,
                  abi: contractAbi,
                  functionName: terms?.paused ? 'unpause' : 'pause',
                }))}>
                  <h3>All-user hold</h3>
                  <p className="admin-description">
                    Current status: {terms?.paused ? 'Held' : 'Active'}. Holding pauses contract transactions for everyone.
                    Unholding resumes access for users who are not individually held.
                  </p>
                  <button
                    className={`submit-button ${terms?.paused ? 'unhold-all-users' : 'hold-all-users'}`}
                    type="submit"
                    disabled={adminBusy || !terms}
                  >
                    {terms?.paused ? 'Unhold all users' : 'Hold all users'}
                  </button>
                </form>
                <div className="admin-grid">
                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client) => {
                    if (!isAddress(adminTokenAddress)) throw new Error('Enter a valid token address.')
                    return client.writeContract({
                      address: CONTRACT_ADDRESS,
                      abi: contractAbi,
                      functionName: 'setToken',
                      args: [getAddress(adminTokenAddress), adminTokenAllowed === 'true'],
                    })
                  })}>
                    <h3>Payment tokens</h3>
                    <label className="field-label" htmlFor="admin-token-address">Token address</label>
                    <input id="admin-token-address" value={adminTokenAddress} onChange={(event) => setAdminTokenAddress(event.target.value.trim())} placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-token-status">New status</label>
                    <select id="admin-token-status" value={adminTokenAllowed} onChange={(event) => setAdminTokenAllowed(event.target.value)}>
                      <option value="true">Allow token</option>
                      <option value="false">Disallow token</option>
                    </select>
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update token access</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client) => {
                    if (!isAddress(adminUserAddress)) throw new Error('Enter a valid user address.')
                    return client.writeContract({
                      address: CONTRACT_ADDRESS,
                      abi: contractAbi,
                      functionName: 'setBlocked',
                      args: [getAddress(adminUserAddress), adminUserBlocked === 'true'],
                    })
                  })}>
                    <h3>User access</h3>
                    <label className="field-label" htmlFor="admin-user-address">User address</label>
                    <input id="admin-user-address" value={adminUserAddress} onChange={(event) => setAdminUserAddress(event.target.value.trim())} placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-user-status">New status</label>
                    <select id="admin-user-status" value={adminUserBlocked} onChange={(event) => setAdminUserBlocked(event.target.value)}>
                      <option value="true">Block user</option>
                      <option value="false">Unblock user</option>
                    </select>
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update user access</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client) => {
                    const rate = parseUnits(adminRoiRate, 2)
                    if (rate > 5_000n) throw new Error('Monthly ROI must be 50% or less.')
                    return client.writeContract({
                      address: CONTRACT_ADDRESS,
                      abi: contractAbi,
                      functionName: 'setRoiRate',
                      args: [Number(adminPlan), rate],
                    })
                  })}>
                    <h3>Plan ROI</h3>
                    <label className="field-label" htmlFor="admin-roi-plan">Plan</label>
                    <select id="admin-roi-plan" value={adminPlan} onChange={(event) => setAdminPlan(event.target.value)}>
                      {[0, 1, 2].map((id) => <option value={id} key={id}>Plan {planNames[id]}</option>)}
                    </select>
                    <label className="field-label" htmlFor="admin-roi-rate">Monthly rate (%)</label>
                    <input id="admin-roi-rate" type="number" min="0" max="50" step="0.01" value={adminRoiRate} onChange={(event) => setAdminRoiRate(event.target.value)} placeholder="e.g. 8" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update monthly ROI</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client) => {
                    const multiplier = parseUnits(adminPlanMultiplier, 4)
                    if (multiplier < 10_000n || multiplier > 100_000n) throw new Error('Plan multiplier must be between 1x and 10x.')
                    return client.writeContract({
                      address: CONTRACT_ADDRESS,
                      abi: contractAbi,
                      functionName: 'setPlanMultiplier',
                      args: [Number(adminPlan), multiplier],
                    })
                  })}>
                    <h3>Plan cap</h3>
                    <label className="field-label" htmlFor="admin-multiplier-plan">Plan</label>
                    <select id="admin-multiplier-plan" value={adminPlan} onChange={(event) => setAdminPlan(event.target.value)}>
                      {[0, 1, 2].map((id) => <option value={id} key={id}>Plan {planNames[id]}</option>)}
                    </select>
                    <label className="field-label" htmlFor="admin-plan-multiplier">Multiplier (x)</label>
                    <input id="admin-plan-multiplier" type="number" min="1" max="10" step="0.0001" value={adminPlanMultiplier} onChange={(event) => setAdminPlanMultiplier(event.target.value)} placeholder="e.g. 2.5" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update plan cap</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client) => {
                    if (!/^\d+$/.test(adminUpgradeDirects)) throw new Error('Enter a whole number of directs.')
                    const plan3x = terms?.plans.find((id) => id === 2) ?? 2
                    return client.writeContract({
                      address: CONTRACT_ADDRESS,
                      abi: contractAbi,
                      functionName: 'setPlanMinDirects',
                      args: [plan3x, BigInt(adminUpgradeDirects)],
                    })
                  })}>
                    <h3>3x upgrade threshold</h3>
                    <label className="field-label" htmlFor="admin-upgrade-directs">Required direct referrals</label>
                    <input id="admin-upgrade-directs" type="number" min="0" step="1" value={adminUpgradeDirects} onChange={(event) => setAdminUpgradeDirects(event.target.value)} placeholder={terms?.minDirects[2]?.toString() ?? '10'} required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update threshold</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const fee = parseUnits(adminField(values, 'Registration fee (18-decimal units)'), 18)
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setRegistrationFee', args: [fee] })
                  })}>
                    <h3>Registration fee</h3>
                    <label className="field-label" htmlFor="admin-registration-fee">Fee (18-decimal units)</label>
                    <input id="admin-registration-fee" name="Registration fee (18-decimal units)" type="number" min="0.000000000000000001" step="any" placeholder="50" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update registration fee</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const income = parseUnits(adminField(values, 'Direct income (18-decimal units)'), 18)
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setDirectIncome', args: [income] })
                  })}>
                    <h3>Direct referral income</h3>
                    <label className="field-label" htmlFor="admin-direct-income">Amount (18-decimal units)</label>
                    <input id="admin-direct-income" name="Direct income (18-decimal units)" type="number" min="0" step="any" placeholder="40" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update direct income</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const min = parseUnits(adminField(values, 'Minimum investment'), 18)
                    const max = parseUnits(adminField(values, 'Maximum investment'), 18)
                    if (min <= 0n || max < min) throw new Error('Investment maximum must be greater than or equal to a positive minimum.')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setInvestLimits', args: [min, max] })
                  })}>
                    <h3>Investment limits</h3>
                    <label className="field-label" htmlFor="admin-invest-min">Minimum (18-decimal units)</label>
                    <input id="admin-invest-min" name="Minimum investment" type="number" min="0" step="any" placeholder="100" required />
                    <label className="field-label" htmlFor="admin-invest-max">Maximum (18-decimal units)</label>
                    <input id="admin-invest-max" name="Maximum investment" type="number" min="0" step="any" placeholder="100000" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update investment limits</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const min = parseUnits(adminField(values, 'Minimum reinvestment'), 18)
                    const max = parseUnits(adminField(values, 'Maximum reinvestment'), 18)
                    if (min <= 0n || max < min) throw new Error('Reinvestment maximum must be greater than or equal to a positive minimum.')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setReinvestLimits', args: [min, max] })
                  })}>
                    <h3>Reinvestment limits</h3>
                    <label className="field-label" htmlFor="admin-reinvest-min">Minimum (18-decimal units)</label>
                    <input id="admin-reinvest-min" name="Minimum reinvestment" type="number" min="0" step="any" placeholder="300" required />
                    <label className="field-label" htmlFor="admin-reinvest-max">Maximum (18-decimal units)</label>
                    <input id="admin-reinvest-max" name="Maximum reinvestment" type="number" min="0" step="any" placeholder="99999" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update reinvestment limits</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const fee = BigInt(adminField(values, 'Reinvest fee in basis points'))
                    if (fee > 1_000n) throw new Error('Reinvest fee must be at most 1000 basis points (10%).')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setReinvestFeeBps', args: [fee] })
                  })}>
                    <h3>Reinvest fee</h3>
                    <label className="field-label" htmlFor="admin-reinvest-fee">Fee (basis points; max 1000)</label>
                    <input id="admin-reinvest-fee" name="Reinvest fee in basis points" type="number" min="0" max="1000" step="1" placeholder="100" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update reinvest fee</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const seconds = BigInt(adminField(values, 'Withdrawal cooldown in seconds'))
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setWithdrawCooldown', args: [seconds] })
                  })}>
                    <h3>Withdrawal cooldown</h3>
                    <label className="field-label" htmlFor="admin-withdraw-cooldown">Cooldown (seconds)</label>
                    <input id="admin-withdraw-cooldown" name="Withdrawal cooldown in seconds" type="number" min="0" step="1" placeholder="864000" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update cooldown</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const level = BigInt(adminField(values, 'Level number'))
                    const bps = BigInt(adminField(values, 'Level percentage in basis points'))
                    if (level < 1n || level > 15n || bps > 5_000n) throw new Error('Level must be 1–15 and percentage at most 5000 basis points (50%).')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setLevelPercent', args: [Number(level), bps] })
                  })}>
                    <h3>Level percentage</h3>
                    <label className="field-label" htmlFor="admin-level-number">Level (1–15)</label>
                    <input id="admin-level-number" name="Level number" type="number" min="1" max="15" step="1" placeholder="1" required />
                    <label className="field-label" htmlFor="admin-level-bps">Percentage (basis points)</label>
                    <input id="admin-level-bps" name="Level percentage in basis points" type="number" min="0" max="5000" step="1" placeholder="1300 = 13%" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update level percentage</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const levels = adminField(values, 'Levels (comma-separated)').split(',').map((value) => value.trim())
                    const percentages = adminField(values, 'Percentages (comma-separated basis points)').split(',').map((value) => value.trim())
                    if (levels.length !== percentages.length || levels.some((value) => !/^\d+$/.test(value)) || percentages.some((value) => !/^\d+$/.test(value))) {
                      throw new Error('Enter matching comma-separated whole-number lists for levels and basis-point percentages.')
                    }
                    const levelNumbers = levels.map(Number)
                    const bpsValues = percentages.map(BigInt)
                    if (levelNumbers.some((level) => level < 1 || level > 15) || bpsValues.some((bps) => bps > 5_000n)) {
                      throw new Error('Levels must be 1–15 and percentages at most 5000 basis points (50%).')
                    }
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setLevelPercentBatch', args: [levelNumbers, bpsValues] })
                  })}>
                    <h3>Batch level percentages</h3>
                    <label className="field-label" htmlFor="admin-level-batch-levels">Levels (comma-separated)</label>
                    <input id="admin-level-batch-levels" name="Levels (comma-separated)" placeholder="1,2,3" required />
                    <label className="field-label" htmlFor="admin-level-batch-bps">Percentages (basis points)</label>
                    <input id="admin-level-batch-bps" name="Percentages (comma-separated basis points)" placeholder="1300,700,400" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update level percentages</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const cap = parseUnits(adminField(values, 'Daily level cap (18-decimal units)'), 18)
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'setLevelDailyCap', args: [cap] })
                  })}>
                    <h3>Daily level income cap</h3>
                    <label className="field-label" htmlFor="admin-level-daily-cap">Cap (18-decimal units)</label>
                    <input id="admin-level-daily-cap" name="Daily level cap (18-decimal units)" type="number" min="0" step="any" placeholder="20" required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update daily cap</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client, values) => {
                    const addresses = adminField(values, 'User addresses (comma-separated)').split(',').map((value) => value.trim())
                    if (addresses.length === 0 || addresses.some((address) => !isAddress(address))) throw new Error('Enter valid comma-separated user addresses.')
                    return client.writeContract({
                      address: CONTRACT_ADDRESS,
                      abi: contractAbi,
                      functionName: 'setBlockedBatch',
                      args: [addresses.map(getAddress), values['New status'] === 'true'],
                    })
                  })}>
                    <h3>Batch user access</h3>
                    <label className="field-label" htmlFor="admin-batch-users">Addresses (comma-separated)</label>
                    <textarea id="admin-batch-users" name="User addresses (comma-separated)" rows={3} placeholder="0x…, 0x…" required />
                    <label className="field-label" htmlFor="admin-batch-status">New status</label>
                    <select id="admin-batch-status" name="New status" defaultValue="true"><option value="true">Block users</option><option value="false">Unblock users</option></select>
                    <button className="submit-button" type="submit" disabled={adminBusy}>Update user access batch</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const newOwner = adminField(values, 'New owner address')
                    if (!isAddress(newOwner) || getAddress(newOwner) === ZERO_REFERRER) throw new Error('Enter a valid, non-zero pending owner address.')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'transferOwnership', args: [getAddress(newOwner)] })
                  })}>
                    <h3>Transfer ownership</h3>
                    <p className="admin-description">Two-step transfer: the new owner must connect and accept before ownership changes.</p>
                    <label className="field-label" htmlFor="admin-new-owner">New owner address</label>
                    <input id="admin-new-owner" name="New owner address" placeholder="0x…" spellCheck={false} required />
                    <button className="submit-button" type="submit" disabled={adminBusy}>Propose new owner</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client, values) => {
                    const tokenInput = adminField(values, 'Liquidity token address')
                    if (!isAddress(tokenInput)) throw new Error('Enter a valid token address.')
                    const token = getAddress(tokenInput)
                    const amountInternal = parseUnits(adminField(values, 'Liquidity amount (18-decimal units)'), 18)
                    if (amountInternal <= 0n) throw new Error('Liquidity amount must be greater than zero.')
                    const allowed = await publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'allowedToken', args: [token] })
                    if (!allowed) throw new Error('Allow this token in Payment tokens before adding liquidity.')
                    const decimals = Number(await publicClient.readContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'tokenDecimals', args: [token] }))
                    const factor = 10n ** BigInt(Math.abs(18 - decimals))
                    if ((decimals < 18 && amountInternal % factor !== 0n) || (decimals > 18 && amountInternal % factor !== 0n)) {
                      throw new Error(`Amount cannot be represented exactly with ${decimals} token decimals.`)
                    }
                    const rawAmount = decimals < 18 ? amountInternal / factor : decimals > 18 ? amountInternal * factor : amountInternal
                    const allowance = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'allowance', args: [account!, CONTRACT_ADDRESS] })
                    if (allowance < rawAmount) {
                      const approvalHash = await client.writeContract({ address: token, abi: erc20Abi, functionName: 'approve', args: [CONTRACT_ADDRESS, rawAmount] })
                      setTxHash(approvalHash)
                      setNotice('Liquidity approval submitted. Waiting for confirmation...')
                      await publicClient.waitForTransactionReceipt({ hash: approvalHash })
                    }
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'addLiquidity', args: [token, amountInternal] })
                  })}>
                    <h3>Add payout liquidity</h3>
                    <label className="field-label" htmlFor="admin-liquidity-token">Allowed token address</label>
                    <input id="admin-liquidity-token" name="Liquidity token address" placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-liquidity-amount">Amount (18-decimal units)</label>
                    <input id="admin-liquidity-amount" name="Liquidity amount (18-decimal units)" type="number" min="0" step="any" required />
                    <p className="admin-description">Requires a token approval followed by the liquidity transaction.</p>
                    <button className="submit-button" type="submit" disabled={adminBusy}>Approve and add liquidity</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client, values) => {
                    const token = adminField(values, 'Treasury token address')
                    const recipient = adminField(values, 'Treasury recipient address')
                    if (!isAddress(token) || !isAddress(recipient) || getAddress(recipient) === ZERO_REFERRER) throw new Error('Enter valid token and non-zero recipient addresses.')
                    const amount = parseUnits(adminField(values, 'Treasury amount (18-decimal units)'), 18)
                    if (amount <= 0n) throw new Error('Treasury amount must be greater than zero.')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'withdrawTreasury', args: [getAddress(token), getAddress(recipient), amount] })
                  })}>
                    <h3>Withdraw treasury fees</h3>
                    <label className="field-label" htmlFor="admin-treasury-token">Allowed token address</label>
                    <input id="admin-treasury-token" name="Treasury token address" placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-treasury-recipient">Recipient address</label>
                    <input id="admin-treasury-recipient" name="Treasury recipient address" placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-treasury-amount">Amount (18-decimal units)</label>
                    <input id="admin-treasury-amount" name="Treasury amount (18-decimal units)" type="number" min="0" step="any" required />
                    <p className="admin-description">The contract enforces treasury and liquidity limits.</p>
                    <button className="submit-button" type="submit" disabled={adminBusy}>Withdraw treasury</button>
                  </form>

                  <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, async (client, values) => {
                    const tokenInput = adminField(values, 'Recovery token address')
                    const recipient = adminField(values, 'Recovery recipient address')
                    if (!isAddress(tokenInput) || !isAddress(recipient) || getAddress(recipient) === ZERO_REFERRER) throw new Error('Enter valid token and non-zero recipient addresses.')
                    const token = getAddress(tokenInput)
                    const decimals = Number(await publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'decimals' }))
                    const rawAmount = parseUnits(adminField(values, 'Recovery amount in token units'), decimals)
                    if (rawAmount <= 0n) throw new Error('Recovery amount must be greater than zero.')
                    return client.writeContract({ address: CONTRACT_ADDRESS, abi: contractAbi, functionName: 'recoverToken', args: [token, getAddress(recipient), rawAmount] })
                  })}>
                    <h3>Recover untracked token</h3>
                    <label className="field-label" htmlFor="admin-recovery-token">Token address</label>
                    <input id="admin-recovery-token" name="Recovery token address" placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-recovery-recipient">Recipient address</label>
                    <input id="admin-recovery-recipient" name="Recovery recipient address" placeholder="0x…" spellCheck={false} required />
                    <label className="field-label" htmlFor="admin-recovery-amount">Amount (token units)</label>
                    <input id="admin-recovery-amount" name="Recovery amount in token units" type="number" min="0" step="any" required />
                    <p className="admin-description">Only works for tokens not whitelisted for payments.</p>
                    <button className="submit-button" type="submit" disabled={adminBusy}>Recover token</button>
                  </form>
                </div>
              </>
            ) : isPendingContractOwner ? (
              <>
                <p className="admin-owner">Pending ownership for: <code>{pendingContractOwner}</code></p>
                <p className="admin-warning"><ShieldAlert size={14} /> Accepting ownership makes this wallet responsible for owner-only contract controls.</p>
                <form className="admin-card admin-form" onSubmit={(event) => void submitAdminAction(event, (client) => client.writeContract({
                  address: CONTRACT_ADDRESS,
                  abi: contractAbi,
                  functionName: 'acceptOwnership',
                }), 'pendingOwner')}>
                  <h3>Accept ownership</h3>
                  <button className="submit-button" type="submit" disabled={adminBusy}>Accept contract ownership</button>
                </form>
              </>
            ) : (
              <p className="admin-error" role="alert">
                {ownerLookupError || (contractOwner
                  ? `Configured admin wallet ${ADMIN_WALLET_ADDRESS} is not the current contract owner (${contractOwner}).`
                  : 'Checking configured admin wallet against the on-chain contract owner…')}
              </p>
            )}
          </section>
        )}

        <section className="metrics" aria-label="Account summary">
          <article className="metric metric-primary reveal-on-scroll">
            <div className="metric-label">TOTAL INVESTED <span title="Value reported by the contract."><CircleHelp size={12} aria-label="Value reported by the contract" /></span></div>
            <div className="metric-value">{loading ? <Skeleton width={60} /> : <Counter target={summary?.totalInvested ?? 0n} decimals={unitDecimals} />}<small>units</small></div>
            <div className="metric-foot">Lifetime deposits</div>
          </article>
          <article className="metric reveal-on-scroll">
            <div className="metric-label">ACTIVE PRINCIPAL</div>
            <div className="metric-value">{loading ? <Skeleton width={60} /> : <Counter target={summary?.activeInvested ?? 0n} decimals={unitDecimals} />}<small>units</small></div>
            <div className="metric-foot">Currently active</div>
          </article>
          <article className="metric metric-earn reveal-on-scroll">
            <div className="metric-label">WITHDRAWABLE</div>
            <div className="metric-value">{loading ? <Skeleton width={60} /> : <Counter target={summary?.withdrawable ?? 0n} decimals={unitDecimals} />}<small>units</small></div>
            <div className="metric-foot">Contract-reported balance</div>
          </article>
          <article className="metric metric-earn reveal-on-scroll">
            <div className="metric-label">PENDING ROI</div>
            <div className="metric-value">{loading ? <Skeleton width={60} /> : <Counter target={summary?.pendingRoi ?? 0n} decimals={unitDecimals} />}<small>units</small></div>
            <div className="metric-foot">Not a guaranteed return</div>
          </article>
        </section>

        <div className="workspace-grid">
          <div className="left-column">
            <section className="data-section positions-section reveal-on-scroll">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">PORTFOLIO</p>
                  <h2>Investment positions</h2>
                </div>
                <span className="count-pill">{investments.filter((item) => item.active).length} active</span>
              </div>
              {!account ? (
                <div className="empty-state"><Wallet size={18} /><strong>Connect a wallet to view positions</strong><span>Your account data is read directly from the contract.</span></div>
              ) : loading ? (
                <div className="empty-state"><LoaderCircle className="spin" size={18} /><span>Loading on-chain positions…</span></div>
              ) : investments.length === 0 ? (
                <div className="empty-state"><ArrowDownLeft size={18} /><strong>No positions found</strong><span>This wallet has no investment records in the contract.</span></div>
              ) : (
                <div className="positions-grid">
                  {investments.map((item, index) => {
                    const earnedTotal = item.earned + item.otherEarned
                    const capPct = item.cap > 0n ? Math.min(100, Math.round((Number(earnedTotal) / Number(item.cap)) * 100)) : 0
                    return (
                      <div key={`${item.startedAt}-${index}`} className={`position-card reveal-on-scroll ${!item.active ? 'is-closed' : ''}`}>
                        <div className="position-header">
                          <div className="position-id-row">
                            <span className="position-badge">#{investments.length - index}</span>
                            <span className="position-date">{new Date(Number(item.startedAt) * 1000).toLocaleDateString()}</span>
                          </div>
                          <span className={`status-pill ${item.active ? 'is-active' : 'is-closed'}`}>{item.active ? 'Active' : 'Closed'}</span>
                        </div>
                        <div className="position-stats">
                          <div className="stat-col">
                            <span className="stat-label">PRINCIPAL</span>
                            <span className="stat-value">{prettyAmount(item.amount, unitDecimals)} units</span>
                          </div>
                          <div className="stat-col">
                            <span className="stat-label">EARNED</span>
                            <span className="stat-value stat-value-earned">{prettyAmount(earnedTotal, unitDecimals)} units</span>
                          </div>
                          <div className="stat-col">
                            <span className="stat-label">MAX CAP</span>
                            <span className="stat-value">{prettyAmount(item.cap, unitDecimals)} units</span>
                          </div>
                        </div>
                        <div className="progress-row">
                          <div className="progress-label-row">
                            <span className="progress-label">ROI Cap Progress</span>
                            <span className="progress-value">{capPct}% ({prettyAmount(earnedTotal, unitDecimals)} / {prettyAmount(item.cap, unitDecimals)} units)</span>
                          </div>
                          <div className="progress-track">
                            <div className="progress-fill" style={{ width: capPct + '%' }} />
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </section>

            <section className="data-section terms-section reveal-on-scroll">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">READ FROM CONTRACT</p>
                  <h2>Plan parameters</h2>
                </div>
                <span className="live-read"><span /> Live</span>
              </div>
              <div className="tiers-grid">
                {planRows.map((planId) => (
                  <div key={planId} className={`tier-card reveal-on-scroll ${is3x && planId === 2 ? 'is-current' : ''}`}>
                    <div className="tier-header">
                      <span className="plan-name-badge">PLAN {planNames[planId]}</span>
                      <span className="directs-pill">Directs required: {terms ? String(terms.minDirects[planId]) : '—'}</span>
                    </div>
                    <div className="tier-metrics">
                      <div className="tier-metric">
                        <span className="tier-metric-label">MULTIPLIER</span>
                        <span className="tier-metric-value">{terms ? (Number(terms.multiplierBps[planId]) / 10000).toFixed(2) + 'x' : '—'}</span>
                      </div>
                      <div className="tier-metric">
                        <span className="tier-metric-label">MONTHLY RATE</span>
                        <span className="tier-metric-value tier-metric-value-earn">{terms ? (Number(terms.roiBps[planId]) / 100).toFixed(2) + '%' : '—'}</span>
                      </div>
                    </div>
                  </div>
                ))}
                {!terms && <div className="tier-unavailable">Plan data unavailable.</div>}
              </div>
              <div className="upgrade-note">
                <CircleHelp size={13} />
                <span>
                  {is3x
                    ? '3x was an auto-upgrade (2.5x → 3x reached). Your current plan is 3x.'
                    : is2x
                      ? '2x is final — it cannot be upgraded. 2.5x auto-upgrades to 3x.'
                      : is25x
                        ? `2.5x → 3x auto-upgrade at ${upgradeDirectsNeeded} directs. You have ${directs}.`
                        : `2.5x → 3x auto-upgrade at ${upgradeDirectsNeeded} directs. 2x is final.`}
                </span>
              </div>
              <p className="terms-note"><CircleHelp size={13} /> Rates and caps are contract parameters, not promises of payment.</p>
            </section>

            <section className="data-section upgrade-progress-section">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">PLAN PROGRESS</p>
                  <h2>Upgrade to 3x</h2>
                </div>
                {upgradeReady && <span className="count-pill">Eligible</span>}
              </div>
              {!account ? (
                <div className="empty-state"><Wallet size={18} /><strong>Connect a wallet to view upgrade progress</strong><span>Your direct referral progress will appear here.</span></div>
              ) : loading ? (
                <div className="empty-state"><LoaderCircle className="spin" size={18} /><span>Loading…</span></div>
              ) : (
                <>
                  <div className="upgrade-progress-card">
                    <div className="upgrade-progress-header">
                      <div className="upgrade-plan-info">
                        <span className="upgrade-plan-name">{is3x ? 'Plan 3x' : is25x ? 'Plan 2.5x' : 'Plan 2x'}</span>
                        <span className="upgrade-plan-status">
                          {is3x ? 'Max tier reached' : is25x ? 'Auto-upgrades at 10 directs' : 'Final plan — cannot upgrade'}
                        </span>
                      </div>
                      {upgradeReady && (
                        <span className="upgrade-check-badge">
                          <Check size={14} /> Eligible
                        </span>
                      )}
                    </div>
                    {is25x && (
                      <>
                        <div className="upgrade-progress-bar-wrap">
                          <div className="upgrade-progress-bar">
                            <div className="upgrade-progress-fill" style={{ width: Math.min(100, (directs / upgradeDirectsNeeded) * 100) + '%' }} />
                          </div>
                          <div className="upgrade-progress-label">
                            <span>{directs} / {upgradeDirectsNeeded} directs</span>
                            <span>{Math.min(100, Math.round((directs / upgradeDirectsNeeded) * 100))}%</span>
                          </div>
                        </div>
                        <div className="upgrade-progress-details">
                          <div className="upgrade-detail">
                            <span className="upgrade-detail-label">Directs needed</span>
                            <span className="upgrade-detail-value">{upgradeDirectsNeeded}</span>
                          </div>
                          <div className="upgrade-detail">
                            <span className="upgrade-detail-label">Current directs</span>
                            <span className="upgrade-detail-value">{directs}</span>
                          </div>
                          <div className="upgrade-detail">
                            <span className="upgrade-detail-label">Remaining</span>
                            <span className="upgrade-detail-value">{Math.max(0, upgradeDirectsNeeded - directs)}</span>
                          </div>
                        </div>
                        {upgradeReady && (
                          <button
                            type="submit"
                            className="submit-button action-button-upgrade"
                            onClick={() => { setAction('upgrade'); selectedTab('upgrade') }}
                          >
                            <Check size={15} /> Confirm upgrade to 3x
                          </button>
                        )}
                      </>
                    )}
                    {is2x && (
                      <p className="form-hint">Plan 2x is final — it cannot be upgraded to 2.5x or 3x.</p>
                    )}
                    {is3x && (
                      <p className="form-hint">You are already on the highest tier (3x). No further upgrades available.</p>
                    )}
                  </div>
                </>
              )}
              <p className="terms-note"><CircleHelp size={13} /> Plan upgrades are automatic when the direct threshold is met. 2x is final.</p>
            </section>

            <section className="data-section chart-section reveal-on-scroll">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">ANALYTICS</p>
                  <h2>Earnings breakdown</h2>
                </div>
                <div className="chart-tabs">
                  <button type="button" className={`chart-tab ${chartTab === 'breakdown' ? 'selected' : ''}`} onClick={() => setChartTab('breakdown')}>Breakdown</button>
                  <button type="button" className={`chart-tab ${chartTab === 'timeline' ? 'selected' : ''}`} onClick={() => setChartTab('timeline')}>Timeline</button>
                </div>
              </div>
              {!account ? (
                <div className="empty-state"><Wallet size={18} /><strong>Connect a wallet to view analytics</strong><span>Earnings data is read directly from the contract.</span></div>
              ) : loading ? (
                <div className="empty-state"><LoaderCircle className="spin" size={18} /><span>Loading analytics…</span></div>
              ) : (
                chartTab === 'breakdown' ? (
                  <div className="chart-breakdown">
                    <div className="chart-donut-wrap">
                      <svg viewBox="0 0 200 200" className="chart-donut">
                        {(() => {
                          const roi = Number(summary?.totalEarned ?? 0n) - Number(summary?.directEarned ?? 0n) - Number(summary?.levelEarned ?? 0n)
                          const direct = Number(summary?.directEarned ?? 0n)
                          const level = Number(summary?.levelEarned ?? 0n)
                          const total = roi + direct + level
                          if (total === 0) return <circle cx="100" cy="100" r="70" fill="none" stroke="var(--line)" strokeWidth="24" />
                          const cx = 100, cy = 100, r = 70
                          const circumference = 2 * Math.PI * r
                          const segments = [
                            { value: roi, color: '#10b981', label: 'ROI' },
                            { value: direct, color: '#3b82f6', label: 'Direct' },
                            { value: level, color: '#f59e0b', label: 'Level' },
                          ].filter(s => s.value > 0)
                          let offset = 0
                          return segments.map((seg, i) => {
                            const pct = seg.value / total
                            const dash = pct * circumference
                            const gap = circumference - dash
                            const currentOffset = offset
                            offset += dash
                            return (
                              <circle
                                key={i}
                                cx={cx} cy={cy} r={r}
                                fill="none"
                                stroke={seg.color}
                                strokeWidth="24"
                                strokeDasharray={`${dash} ${gap}`}
                                strokeDashoffset={-currentOffset}
                                transform="rotate(-90 100 100)"
                                strokeLinecap="round"
                              />
                            )
                          })
                        })()}
                        <text x="100" y="95" textAnchor="middle" className="chart-donut-center-value">{prettyAmount(summary?.totalEarned, unitDecimals)}</text>
                        <text x="100" y="112" textAnchor="middle" className="chart-donut-center-label">Total Earned</text>
                      </svg>
                      <div className="chart-legend">
                        <div className="chart-legend-item">
                          <span className="chart-legend-dot" style={{ background: '#10b981' }} />
                          <span className="chart-legend-label">ROI Income</span>
                          <span className="chart-legend-value">{prettyAmount((summary?.totalEarned ?? 0n) - (summary?.directEarned ?? 0n) - (summary?.levelEarned ?? 0n), unitDecimals)}</span>
                        </div>
                        <div className="chart-legend-item">
                          <span className="chart-legend-dot" style={{ background: '#3b82f6' }} />
                          <span className="chart-legend-label">Direct Income</span>
                          <span className="chart-legend-value">{prettyAmount(summary?.directEarned, unitDecimals)}</span>
                        </div>
                        <div className="chart-legend-item">
                          <span className="chart-legend-dot" style={{ background: '#f59e0b' }} />
                          <span className="chart-legend-label">Level Income</span>
                          <span className="chart-legend-value">{prettyAmount(summary?.levelEarned, unitDecimals)}</span>
                        </div>
                      </div>
                    </div>
                    <div className="chart-stats-row">
                      <div className="chart-stat">
                        <span className="chart-stat-label">Total Earned</span>
                        <span className="chart-stat-value">{prettyAmount(summary?.totalEarned, unitDecimals)}</span>
                      </div>
                      <div className="chart-stat">
                        <span className="chart-stat-label">Withdrawable</span>
                        <span className="chart-stat-value">{prettyAmount(summary?.withdrawable, unitDecimals)}</span>
                      </div>
                      <div className="chart-stat">
                        <span className="chart-stat-label">Total Withdrawn</span>
                        <span className="chart-stat-value">{prettyAmount(summary?.totalWithdrawn, unitDecimals)}</span>
                      </div>
                      <div className="chart-stat">
                        <span className="chart-stat-label">Pending ROI</span>
                        <span className="chart-stat-value">{prettyAmount(summary?.pendingRoi, unitDecimals)}</span>
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="chart-timeline">
                    {investments.length === 0 ? (
                      <div className="empty-state"><ArrowDownLeft size={18} /><strong>No positions found</strong><span>Investments will appear here once made.</span></div>
                    ) : (
                      <div className="timeline-list">
                        {investments.map((item, index) => {
                          const earnedTotal = item.earned + item.otherEarned
                          const capPct = item.cap > 0n ? Math.min(100, Math.round((Number(earnedTotal) / Number(item.cap)) * 100)) : 0
                          return (
                            <div key={`${item.startedAt}-${index}`} className="timeline-item">
                              <div className="timeline-dot" />
                              <div className="timeline-content">
                                <div className="timeline-header">
                                  <span className="timeline-position">Position #{investments.length - index}</span>
                                  <span className="timeline-date">{new Date(Number(item.startedAt) * 1000).toLocaleDateString()}</span>
                                </div>
                                <div className="timeline-bar">
                                  <div className="timeline-bar-fill" style={{ width: capPct + '%' }} />
                                </div>
                                <div className="timeline-stats">
                                  <span>Principal: {prettyAmount(item.amount, unitDecimals)}</span>
                                  <span>Earned: {prettyAmount(earnedTotal, unitDecimals)}</span>
                                  <span>Cap: {prettyAmount(item.cap, unitDecimals)}</span>
                                  <span className="timeline-pct">{capPct}%</span>
                                </div>
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              )}
              <p className="terms-note"><CircleHelp size={13} /> Analytics based on on-chain contract data. Not a guarantee of future returns.</p>
            </section>

            <section className="data-section levels-section">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">DOWNLINE NETWORK</p>
                  <h2>Level business</h2>
                </div>
                <span className="live-read"><span /> Live</span>
              </div>
              {!account ? (
                <div className="empty-state"><Wallet size={18} /><strong>Connect a wallet to view level data</strong><span>Level business and income data is read directly from the contract.</span></div>
              ) : levelBusiness.length === 0 ? (
                <div className="empty-state"><LoaderCircle className="spin" size={18} /><span>Loading level data…</span></div>
              ) : (
                <>
                  <div className="levels-grid">
                    {Array.from({ length: 15 }, (_, i) => i + 1).map((level) => {
                      const business = levelBusiness[level] ?? 0n
                      const earned = levelEarned[level] ?? 0n
                      const pct = levelPercentages[level] ?? 0n
                      const maxBusiness = Math.max(...levelBusiness.slice(1).map(Number), 1)
                      const barWidth = business > 0n ? Math.max(4, Math.round((Number(business) / maxBusiness) * 100)) : 0
                      return (
                        <div key={level} className="level-row">
                          <div className="level-badge">L{level}</div>
                          <div className="level-info">
                            <div className="level-bar-row">
                              <div className="level-bar-track">
                                <div className="level-bar-fill" style={{ width: barWidth + '%' }} />
                              </div>
                              <span className="level-pct">{(Number(pct) / 100).toFixed(2)}%</span>
                            </div>
                            <div className="level-stats">
                              <span className="level-stat"><span className="level-stat-label">Business</span> {prettyAmount(business, unitDecimals)}</span>
                              <span className="level-stat"><span className="level-stat-label">Earned</span> {prettyAmount(earned, unitDecimals)}</span>
                            </div>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                  <div className="level-summary">
                    <div className="level-summary-item">
                      <span className="level-summary-label">Total Level Business</span>
                      <span className="level-summary-value">{prettyAmount(levelBusiness.slice(1).reduce((a, b) => a + b, 0n), unitDecimals)}</span>
                    </div>
                    <div className="level-summary-item">
                      <span className="level-summary-label">Total Level Earned</span>
                      <span className="level-summary-value">{prettyAmount(levelEarned.slice(1).reduce((a, b) => a + b, 0n), unitDecimals)}</span>
                    </div>
                    <div className="level-summary-item">
                      <span className="level-summary-label">Direct Count</span>
                      <span className="level-summary-value">{summary?.directCount?.toString() ?? '0'}</span>
                    </div>
                  </div>
                </>
              )}
              <p className="terms-note"><CircleHelp size={13} /> Level income pays % of downline ROI. Level N requires N direct referrals. Max 20 tokens/level/day.</p>
            </section>

            <section className="data-section referral-section">
              <div className="section-heading">
                <div>
                  <p className="eyebrow">REFERRAL NETWORK</p>
                  <h2>Invite & earn</h2>
                </div>
                <span className="live-read"><span /> Live</span>
              </div>
              {!account ? (
                <div className="empty-state"><Wallet size={18} /><strong>Connect a wallet to view referral data</strong><span>Your referral link and stats will appear here.</span></div>
              ) : (
                <>
                  <div className="referral-link-box">
                    <div className="referral-link-label">Your referral link</div>
                    <div className="referral-link-row">
                      <code className="referral-link-url">https://dexmitra.com?ref={shortAddress(account)}</code>
                      <button
                        type="button"
                        className={`referral-copy-btn ${copiedLink ? 'copied' : ''}`}
                        onClick={() => {
                          navigator.clipboard.writeText(`https://dexmitra.com?ref=${account}`).then(() => {
                            setCopiedLink(true)
                            setTimeout(() => setCopiedLink(false), 2000)
                          }).catch(() => {})
                        }}
                      >
                        {copiedLink ? <Check size={14} /> : <ExternalLink size={14} />}
                        {copiedLink ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                    <p className="form-hint">Share this link. When someone registers using your address as referrer, you earn 40 direct income + level bonuses.</p>
                  </div>
                  <div className="referral-stats-grid">
                    <div className="referral-stat-card">
                      <span className="referral-stat-label">Direct Referrals</span>
                      <span className="referral-stat-value">{summary?.directCount ? summary.directCount.toString() : '0'}</span>
                    </div>
                    <div className="referral-stat-card">
                      <span className="referral-stat-label">Direct Income</span>
                      <span className="referral-stat-value">{prettyAmount(summary?.directEarned, unitDecimals)}</span>
                    </div>
                    <div className="referral-stat-card">
                      <span className="referral-stat-label">Level Income</span>
                      <span className="referral-stat-value">{prettyAmount(summary?.levelEarned, unitDecimals)}</span>
                    </div>
                    <div className="referral-stat-card">
                      <span className="referral-stat-label">Total Earned</span>
                      <span className="referral-stat-value">{prettyAmount(summary?.totalEarned, unitDecimals)}</span>
                    </div>
                  </div>
                  {summary && summary.directCount > 0n && (
                    <div className="referral-tier-info">
                      <CircleHelp size={13} />
                      <span>
                        {Number(summary.directCount) >= 10
                          ? 'You have 10+ directs — eligible for 3x auto-upgrade!'
                          : `You have ${summary.directCount.toString()} direct(s). Need 10 directs for 2.5x → 3x auto-upgrade.`}
                      </span>
                    </div>
                  )}
                </>
              )}
              <p className="terms-note"><CircleHelp size={13} /> Referral rewards are contract parameters, not promises of payment.</p>
            </section>

          </div>

          <aside className="action-panel reveal-on-scroll">
            <div className="section-content">
              <div className="action-heading">
                <div>
                  <p className="eyebrow">CONTRACT ACTIONS</p>
                  <h2>Manage account</h2>
                </div>
                <span className="action-chain">BSC</span>
              </div>
              <div className="action-tabs" role="tablist" aria-label="Contract action">
                {(['register', 'invest', 'withdraw', 'reinvest', 'upgrade'] as Action[]).map((tab) => (
                  <button
                    className={`action-tab ${action === tab ? 'selected' : ''} ${tab === 'upgrade' ? 'action-utility' : ''}`}
                    type="button"
                    role="tab"
                    aria-selected={action === tab}
                    disabled={securedUserSaveBusy || busy}
                    key={tab}
                    onClick={() => selectedTab(tab)}
                  >
                    <span>{tab === 'upgrade' ? 'Plan' : tab}</span>
                  </button>
                ))}
              </div>
              <form className="action-form" onSubmit={(event) => void submitAction(event)}>
                {coinHoldUntil && coinHoldUntil.wallet.toLowerCase() === account?.toLowerCase() && coinHoldUntil.holdUntil && (
                  <p className="coin-hold-notice" role="status">
                    Gold and silver coin trading are locked until {new Date(coinHoldUntil.holdUntil).toLocaleString()} after your confirmed investment.
                  </p>
                )}
                {coinHoldError && coinHoldError.wallet.toLowerCase() === account?.toLowerCase() && <p className="coin-hold-error" role="alert">Could not check the coin hold status: {coinHoldError.message}</p>}
                {pendingCoinHold && pendingCoinHold.wallet.toLowerCase() === account?.toLowerCase() && (
                  <button className="submit-button" type="button" disabled={coinHoldRetryBusy} onClick={() => void retryInvestmentCoinHold()}>
                    {coinHoldRetryBusy ? 'Recording 30-day hold…' : 'Retry recording 30-day hold'}
                  </button>
                )}
                {!['upgrade', 'reinvest'].includes(action) && <label className="field-label" htmlFor="token-address">Payment token</label>}
                {!['upgrade', 'reinvest'].includes(action) && <select id="token-address" value={tokenAddress} onChange={(event) => setTokenAddress(event.target.value)}>{PAYMENT_TOKENS.filter((token) => !(action === 'withdraw' && token.symbol === 'GC')).map((token) => <option value={token.address} key={token.address}>{token.symbol} · {token.name}</option>)}</select>}
                {!['upgrade', 'reinvest'].includes(action) && <div className={`token-validation ${tokenAllowed === true ? 'valid' : tokenAllowed === false ? 'invalid' : ''}`}>{tokenAllowed === true ? `${tokenSymbol} · ${tokenDecimals} decimals · allowed by contract` : tokenAllowed === false ? 'Token is not allowed by the contract' : 'Checking token with the contract…'}</div>}

                {action === 'register' && (
                  <>
                    <label className="field-label" htmlFor="referrer">Upline wallet address</label>
                    <div className="referrer-segment">
                      <button type="button" className={`referrer-btn ${referrerMode === 'manual' ? 'selected' : ''}`} disabled={securedUserSaveBusy || busy} onClick={() => { setReferrerMode('manual'); if (referrer === ZERO_REFERRER) setReferrer(''); setSecuredUserRecordId(null); setSecuredUserRecordWallet(null); setSecuredUserFormValid(false) }}>Enter upline</button>
                      <button type="button" className={`referrer-btn ${referrerMode === 'root' ? 'selected' : ''}`} disabled={securedUserSaveBusy || busy} onClick={() => { setReferrerMode('root'); setReferrer(ZERO_REFERRER); setSecuredUserRecordId(null); setSecuredUserRecordWallet(null); setSecuredUserFormValid(false) }}>No referrer</button>
                    </div>
                    <input id="referrer" value={referrer} onChange={(event) => { setReferrer(event.target.value.trim()); setSecuredUserRecordId(null); setSecuredUserRecordWallet(null); setSecuredUserFormValid(false) }} placeholder="0x…" spellCheck={false} autoComplete="off" disabled={referrerMode === 'root' || securedUserSaveBusy || busy} />
                    <p className="form-hint">{referrerMode === 'root' ? 'Root registration: upline wallet will be set to 0x0000…0000 automatically.' : 'Must be an already-registered account address.'}</p>
                    <label className="field-label" htmlFor="registration-plan">Plan</label>
                    <select id="registration-plan" value={plan} disabled={securedUserSaveBusy || busy} onChange={(event) => { setPlan(event.target.value); setSecuredUserFormValid(false); setSecuredUserRecordId(null); setSecuredUserRecordWallet(null) }}>{eligiblePlans.map((planId) => <option value={planId} key={planId}>Plan {planNames[planId]}</option>)}</select>
                    {requiresSecuredUserDetails && (
                      <section className="secured-user-registration" aria-label="Required 2x plan security details">
                        <div>
                          <p className="eyebrow">REQUIRED FOR 2X PLAN</p>
                          <h3>Secured users details</h3>
                        </div>
                        <p className="secured-user-registration-warning" role="note">
                          {securedUsersApiConfigured
                            ? 'Your Aadhaar images are stored privately. Sign the wallet authorization to save these details before registering for 2x.'
                            : 'Supabase is not configured. Details cannot be saved, so 2x registration is unavailable until secure storage is set up.'}
                        </p>
                        <fieldset
                          className="secured-user-registration-fields"
                          disabled={securedUserSaveBusy || busy}
                          onChange={(event) => {
                            const fields = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea'))
                            const fileFields = fields.filter((field): field is HTMLInputElement => field instanceof HTMLInputElement && field.type === 'file')
                            const files = fileFields.map((field) => field.files?.[0])
                            const allowedTypes = ['image/jpeg', 'image/png']
                            const validFiles = files.length === 2 && files.every((file) => file && allowedTypes.includes(file.type) && file.size > 0 && file.size <= 10 * 1024 * 1024)
                            const coinCheckboxes = fields.filter((field): field is HTMLInputElement => field instanceof HTMLInputElement && field.type === 'checkbox')
                            const selectedCoins = coinCheckboxes.filter((field) => field.checked)
                            const selectedGold = coinCheckboxes.some((field) => field.name === '2x gold selected' && field.checked)
                            const selectedSilver = coinCheckboxes.some((field) => field.name === '2x silver selected' && field.checked)
                            const fieldValue = (name: string) => fields.find((field) => field.name === name)?.value ?? ''
                            const validCoinTotals =
                              (!selectedGold || Boolean(totalCoinValue('gold', fieldValue('2x gold quantity'), fieldValue('2x gold weight per coin'), COIN_UNIT_PRICES.gold))) &&
                              (!selectedSilver || Boolean(totalCoinValue('silver', fieldValue('2x silver quantity'), fieldValue('2x silver weight per coin'), COIN_UNIT_PRICES.silver)))
                            setSelectedSecurityAssets({
                              gold: selectedGold,
                              silver: selectedSilver,
                            })
                            setSecuredUserFormValid(fields.every((field) => field.checkValidity()) && validFiles && selectedCoins.length > 0 && validCoinTotals)
                            setSecuredUserRecordId(null)
                            setSecuredUserRecordWallet(null)
                          }}
                        >
                          <label className="secured-user-field">
                            <span className="field-label">Name</span>
                            <input name="2x name" type="text" autoComplete="name" maxLength={160} placeholder="Full name" required />
                          </label>
                          <label className="secured-user-field">
                            <span className="field-label">Mobile number</span>
                            <input name="2x mobile number" type="tel" autoComplete="off" placeholder="Mobile number" required />
                          </label>
                          <label className="secured-user-field">
                            <span className="field-label">Aadhaar number (12 digits)</span>
                            <input name="2x Aadhaar number" type="text" inputMode="numeric" autoComplete="off" pattern="[0-9]{12}" maxLength={12} placeholder="12-digit Aadhaar number" required />
                          </label>
                          <label className="secured-user-field">
                            <span className="field-label">Address</span>
                            <textarea name="2x address" autoComplete="street-address" maxLength={500} placeholder="Full address" rows={2} required />
                          </label>
                          <label className="secured-user-field">
                            <span className="field-label">Aadhaar front (JPG, PNG; max 10 MB)</span>
                            <input name="2x Aadhaar front" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" required />
                          </label>
                          <label className="secured-user-field">
                            <span className="field-label">Aadhaar back (JPG, PNG; max 10 MB)</span>
                            <input name="2x Aadhaar back" type="file" accept=".jpg,.jpeg,.png,image/jpeg,image/png" required />
                          </label>
                          <p className="secured-user-coin-hint">Weights are per coin. Total value = quantity × per-coin weight × rate. Gold: ₹18,000/g; silver: ₹250/g.</p>
                          <section className="secured-user-coin-group" aria-label="Gold coin details">
                            <label className="secured-user-coin-toggle">
                              <input name="2x gold selected" type="checkbox" checked={selectedSecurityAssets.gold} onChange={(event) => setSelectedSecurityAssets((current) => ({ ...current, gold: event.target.checked }))} />
                              <span>Gold coin</span>
                            </label>
                            {selectedSecurityAssets.gold && (
                              <div className="secured-user-coin-fields">
                                <label className="secured-user-field">
                                  <span className="field-label">Gold quantity</span>
                                  <input name="2x gold quantity" type="number" min="1" step="1" placeholder="Number of gold coins" value={coinQuantities.gold} onChange={(event) => setCoinQuantities((current) => ({ ...current, gold: event.target.value }))} required />
                                </label>
                                <label className="secured-user-field">
                                  <span className="field-label">Gold weight per coin (g)</span>
                                  <select name="2x gold weight per coin" value={coinWeights.gold} onChange={(event) => setCoinWeights((current) => ({ ...current, gold: event.target.value }))} required>
                                    <option value="">Select per-coin weight</option>
                                    {COIN_WEIGHT_OPTIONS.gold.map((weight) => <option value={weight} key={weight}>{weight} g</option>)}
                                  </select>
                                </label>
                                <label className="secured-user-field">
                                  <span className="field-label">Gold unit price (₹/g)</span>
                                  <input name="2x gold unit price" type="number" value={COIN_UNIT_PRICES.gold} readOnly />
                                </label>
                                <label className="secured-user-field">
                                  <span className="field-label">Gold total value (₹)</span>
                                  <input name="2x gold total value" type="number" value={totalCoinValue('gold', coinQuantities.gold, coinWeights.gold, COIN_UNIT_PRICES.gold)} readOnly />
                                </label>
                              </div>
                            )}
                          </section>
                          <section className="secured-user-coin-group" aria-label="Silver coin details">
                            <label className="secured-user-coin-toggle">
                              <input name="2x silver selected" type="checkbox" checked={selectedSecurityAssets.silver} onChange={(event) => setSelectedSecurityAssets((current) => ({ ...current, silver: event.target.checked }))} />
                              <span>Silver coin</span>
                            </label>
                            {selectedSecurityAssets.silver && (
                              <div className="secured-user-coin-fields">
                                <label className="secured-user-field">
                                  <span className="field-label">Silver quantity</span>
                                  <input name="2x silver quantity" type="number" min="1" step="1" placeholder="Number of silver coins" value={coinQuantities.silver} onChange={(event) => setCoinQuantities((current) => ({ ...current, silver: event.target.value }))} required />
                                </label>
                                <label className="secured-user-field">
                                  <span className="field-label">Silver weight per coin (g)</span>
                                  <select name="2x silver weight per coin" value={coinWeights.silver} onChange={(event) => setCoinWeights((current) => ({ ...current, silver: event.target.value }))} required>
                                    <option value="">Select per-coin weight</option>
                                    {COIN_WEIGHT_OPTIONS.silver.map((weight) => <option value={weight} key={weight}>{weight} g</option>)}
                                  </select>
                                </label>
                                <label className="secured-user-field">
                                  <span className="field-label">Silver unit price (₹/g)</span>
                                  <input name="2x silver unit price" type="number" value={COIN_UNIT_PRICES.silver} readOnly />
                                </label>
                                <label className="secured-user-field">
                                  <span className="field-label">Silver total value (₹)</span>
                                  <input name="2x silver total value" type="number" value={totalCoinValue('silver', coinQuantities.silver, coinWeights.silver, COIN_UNIT_PRICES.silver)} readOnly />
                                </label>
                              </div>
                            )}
                          </section>
                          <label className="secured-user-field">
                            <span className="field-label">Upline name</span>
                            <input name="2x referrer name" type="text" autoComplete="off" placeholder="Referrer name" required />
                          </label>
                          <label className="secured-user-field">
                            <span className="field-label">Upline mobile number</span>
                            <input name="2x referrer mobile number" type="tel" autoComplete="off" placeholder="Referrer mobile number" required />
                          </label>
                        </fieldset>
                        <button
                          className="submit-button"
                          type="button"
                          disabled={!securedUsersApiConfigured || !securedUserFormValid || securedUserSaveBusy || busy}
                          onClick={(event) => {
                            const form = event.currentTarget.form
                            if (!form) {
                              setSecuredUserError('Could not access the secured-user form.')
                              return
                            }
                            setSecuredUserSaveBusy(true)
                            setSecuredUserError('')
                            void saveSecuredUserDetails(form)
                              .catch((saveError) => setSecuredUserError(readableError(saveError)))
                              .finally(() => setSecuredUserSaveBusy(false))
                          }}
                        >
                          {securedUserSaveBusy ? 'Saving securely…' : securedUserRecordId ? 'Details saved' : 'Save secured details'}
                        </button>
                        {securedUserRecordId && securedUserRecordWallet?.toLowerCase() === account?.toLowerCase() && (
                          <p className="secured-user-feedback" role="status">Details are saved for this wallet. You can continue with 2x registration.</p>
                        )}
                      </section>
                    )}
                  </>
                )}

                {action === 'upgrade' && (
                  <>
                    <label className="field-label" htmlFor="upgrade-plan">Plan</label>
                    <select id="upgrade-plan" value={plan3xId} disabled>
                      <option value={plan3xId}>Plan 3x (auto-upgrade only)</option>
                    </select>
                    <p className="form-hint">
                      {is3x
                        ? 'You are already on 3x (reached by auto-upgrade). No manual upgrade is needed.'
                        : is2x
                          ? '2x is final and can never be upgraded.'
                          : is25x
                            ? upgradeReady
                              ? `You have ${directs} directs (need ${upgradeDirectsNeeded}). You can confirm the 2.5x → 3x upgrade.`
                              : `You need ${upgradeDirectsNeeded} directs for 3x. You have ${directs}.`
                            : `Only 2.5x users can upgrade to 3x, and only with ${upgradeDirectsNeeded} directs.`}
                    </p>
                  </>
                )}

                {['invest', 'withdraw', 'reinvest'].includes(action) && (
                  <>
                    <label className="field-label" htmlFor="amount">Amount</label>
                    <div className="amount-wrap"><input id="amount" type="number" min={action === 'invest' ? formatUnits(minimumInvestment / tokenScale, tokenDecimals) : '0'} max={action === 'invest' ? formatUnits(maximumInvestment / tokenScale, tokenDecimals) : undefined} step="any" inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} placeholder="0.00" required /><span>{action === 'reinvest' ? 'units' : tokenSymbol}</span></div>
                    {action === 'invest' && terms && <p className="form-hint">Range: {prettyAmount(minimumInvestment / tokenScale, tokenDecimals)} to {prettyAmount(maximumInvestment / tokenScale, tokenDecimals)} {tokenSymbol}. The contract may enforce a narrower range.</p>}
                    {action === 'withdraw' && (
                      <>
                        <p className="form-hint">Available: {prettyAmount(summary?.withdrawable, unitDecimals)} contract units</p>
                        <div className={`withdraw-cooldown ${withdrawalDateAllowed ? withdrawCooldownRemaining <= 0 ? 'ready' : 'on-cooldown' : 'monthly-closed'}`}>
                          <span className="withdraw-cooldown-label">
                            {!withdrawalDateAllowed
                              ? 'Withdrawals open on the 1st (UTC)'
                              : withdrawCooldownRemaining <= 0
                                ? '✓ Withdrawal available'
                                : '⏳ Next withdrawal in'}
                          </span>
                          {withdrawCooldownRemaining > 0 && <span className="withdraw-cooldown-timer">{formatCooldown(withdrawCooldownRemaining)}</span>}
                        </div>
                        <p className="form-hint">Withdrawals are limited to the first day of each month (UTC).</p>
                      </>
                    )}
                    {action === 'reinvest' && <p className="form-hint">Reinvest amount uses the contract's {unitDecimals}-decimal internal unit.</p>}
                  </>
                )}

                <div className="receipt-box">
                  <div className="receipt-row"><span className="label">Contract method</span><span className="value">{action === 'upgrade' ? 'upgradePlan' : action}</span></div>
                  {action === 'register' && (
                    <div className="receipt-row"><span className="label">Registration fee</span><span className="value">{prettyAmount(terms ? terms.registrationFee / tokenScale : undefined, tokenDecimals)} {tokenSymbol}</span></div>
                  )}
                </div>

                <button className={`submit-button action-button-${action}`} type="submit" disabled={submitDisabled}>
                  {busy ? <><span className="loader"></span> Processing</> : <>{action === 'withdraw' ? <ArrowUpRight size={15} /> : <ArrowDownLeft size={15} />}{action === 'upgrade' ? 'Confirm plan change' : action === 'register' && requiresSecuredUserDetails && !securedUserRecordId ? 'Save secured details first' : action === 'register' ? 'Register account' : `${action[0].toUpperCase()}${action.slice(1)}`}</>}
                </button>
                {!account && <p className="connect-hint">Connect a wallet to enable transactions.</p>}
                {terms?.paused && <p className="connect-hint">Contract is paused. New transactions are disabled.</p>}
              </form>
              {canConfirmCoinHandover && account && (
                <section className="coin-handover-card" aria-label="Coin receipt confirmation">
                  <div className="coin-handover-heading">
                    <h3>Registered coin handover</h3>
                    <button
                      className="icon-button"
                      type="button"
                      onClick={() => setRefreshVersion((version) => version + 1)}
                      aria-label="Refresh coin handover status"
                      title="Refresh handover status"
                    >
                      <RefreshCw size={14} />
                    </button>
                  </div>
                  {!currentCoinHandoverStatus ? (
                    <p>{securedUsersApiConfigured ? 'Checking management authorization…' : 'Supabase must be configured to check for management authorization.'}</p>
                  ) : currentCoinHandoverStatus.error && !currentCoinHandoverStatus.handover ? (
                    <p className="coin-handover-error" role="alert">{currentCoinHandoverStatus.error}</p>
                  ) : !currentCoinHandoverStatus.handover ? (
                    <p>Awaiting management authorization for the combined gold and silver coin handover.</p>
                  ) : currentCoinHandoverStatus.handover.receivedAt ? (
                    <p className="coin-handover-confirmed" role="status">
                      Receipt confirmed by {currentCoinHandoverStatus.handover.recipientName} on {new Date(currentCoinHandoverStatus.handover.receivedAt).toLocaleString()}.
                    </p>
                  ) : (
                    <>
                      {currentCoinHandoverStatus.error && <p className="coin-handover-error" role="alert">{currentCoinHandoverStatus.error}</p>}
                      <p>
                        Management authorized this combined handover of your registered coins on {new Date(currentCoinHandoverStatus.handover.authorizedAt).toLocaleString()}.
                        Confirm only after you have received the coins. This confirmation does not cancel the 30-day trading hold.
                      </p>
                      <p>Authorized coins: {formatCoinHandoverHoldings(currentCoinHandoverStatus.handover)}.</p>
                      <form className="coin-handover-form" onSubmit={(event) => void submitCoinReceipt(event)}>
                        <label className="field-label" htmlFor="coin-recipient-name">Recipient name</label>
                        <input
                          id="coin-recipient-name"
                          value={recipientName}
                          onChange={(event) => setRecipientName(event.target.value)}
                          minLength={2}
                          maxLength={100}
                          autoComplete="name"
                          required
                        />
                        <button className="submit-button" type="submit" disabled={coinReceiptBusy}>
                          {coinReceiptBusy ? 'Signing receipt…' : 'Confirm coin receipt'}
                        </button>
                      </form>
                    </>
                  )}
                </section>
              )}
              <div className="action-disclaimer"><ShieldAlert size={14} /><span>Transactions are irreversible. Verify the token, amount, and contract address before approving.</span></div>
            </div>
          </aside>
        </div>

        <footer className="page-footer reveal-on-scroll">
          <span><span className="footer-status" /> Reading from BNB Smart Chain</span>
          <span>Contract values are provided as-is; verify them on <a href={`https://bscscan.com/address/${CONTRACT_ADDRESS}`} target="_blank" rel="noreferrer">BscScan <ExternalLink size={11} /></a></span>
        </footer>
      </main>
      )}
    </div>
  )
}

export default App