/*
Copyright (C) 2023-2026 QuantumNous

This program is free software: you can redistribute it and/or modify
it under the terms of the GNU Affero General Public License as
published by the Free Software Foundation, either version 3 of the
License, or (at your option) any later version.

This program is distributed in the hope that it will be useful,
but WITHOUT ANY WARRANTY; without even the implied warranty of
MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
GNU Affero General Public License for more details.

You should have received a copy of the GNU Affero General Public License
along with this program. If not, see <https://www.gnu.org/licenses/>.

For commercial licensing, please contact support@quantumnous.com
*/
import i18next from 'i18next'
import { useState, useCallback, useRef } from 'react'
import { toast } from 'sonner'

import { handleServerError } from '@/lib/handle-server-error'

import {
  calculateAmount,
  calculateStripeAmount,
  calculateWaffoAmount,
  calculateWaffoPancakeAmount,
  requestPayment,
  requestStripePayment,
  isApiSuccess,
} from '../api'
import {
  isStripePayment,
  isWaffoPayment,
  isWaffoPancakePayment,
  submitPaymentForm,
} from '../lib'
import type { AmountRequest, AmountResponse, PaymentQuote } from '../types'

// ============================================================================
// Payment Hook
// ============================================================================

type AmountCalculator = (request: AmountRequest) => Promise<AmountResponse>

export interface PaymentAmountCalculators {
  regular: AmountCalculator
  stripe: AmountCalculator
  waffo: AmountCalculator
  waffoPancake: AmountCalculator
}

const defaultPaymentAmountCalculators: PaymentAmountCalculators = {
  regular: calculateAmount,
  stripe: calculateStripeAmount,
  waffo: calculateWaffoAmount,
  waffoPancake: calculateWaffoPancakeAmount,
}

async function requestPaymentQuote(
  topupAmount: number,
  paymentType: string,
  calculators: PaymentAmountCalculators
): Promise<PaymentQuote> {
  let calculator = calculators.regular
  if (isStripePayment(paymentType)) {
    calculator = calculators.stripe
  } else if (isWaffoPayment(paymentType)) {
    calculator = calculators.waffo
  } else if (isWaffoPancakePayment(paymentType)) {
    calculator = calculators.waffoPancake
  }

  const response = await calculator({ amount: topupAmount })
  if (!isApiSuccess(response) || response.success === false) throw response

  const money = response.data
  const epay = calculator === calculators.regular
  const base = epay ? (response.base_quota ?? 0) : 0
  const bonus = epay ? (response.bonus_quota ?? 0) : 0
  if (
    typeof money !== 'string' ||
    !/^\d+(?:\.\d{1,2})?$/.test(money) ||
    !Number.isFinite(Number(money)) ||
    Number(money) <= 0 ||
    !Number.isSafeInteger(base) ||
    base < 0 ||
    !Number.isSafeInteger(bonus) ||
    bonus < 0 ||
    (bonus > 0 && base === 0) ||
    !Number.isSafeInteger(base + bonus)
  ) {
    throw new Error(i18next.t('Payment quote unavailable. Try again.'))
  }

  return {
    topupAmount,
    paymentType,
    epay,
    money,
    base_quota: base,
    bonus_quota: bonus,
    bonus_ineligible_reason: epay
      ? response.bonus_ineligible_reason
      : undefined,
  }
}

export async function requestPaymentAmount(
  topupAmount: number,
  paymentType: string,
  calculators: PaymentAmountCalculators = defaultPaymentAmountCalculators
): Promise<number> {
  try {
    const quote = await requestPaymentQuote(
      topupAmount,
      paymentType,
      calculators
    )
    return Number(quote.money)
  } catch {
    return 0
  }
}

export function usePayment() {
  const [quote, setQuote] = useState<PaymentQuote | null>(null)
  const [calculating, setCalculating] = useState(false)
  const [processing, setProcessing] = useState(false)
  const requestId = useRef(0)

  const calculatePaymentAmount = useCallback(
    async (topupAmount: number, paymentType: string, confirming = false) => {
      const id = ++requestId.current
      setQuote(null)
      if (!Number.isSafeInteger(topupAmount) || topupAmount <= 0) {
        setCalculating(false)
        return 0
      }
      try {
        setCalculating(true)
        const next = await requestPaymentQuote(
          topupAmount,
          paymentType,
          defaultPaymentAmountCalculators
        )
        if (id !== requestId.current) return 0
        setQuote(next)
        return Number(next.money)
      } catch (error) {
        if (confirming && id === requestId.current) {
          handleServerError(
            error,
            i18next.t('Payment quote unavailable. Try again.')
          )
        }
        return 0
      } finally {
        if (id === requestId.current) setCalculating(false)
      }
    },
    []
  )

  // Process payment
  const processPayment = useCallback(
    async (topupAmount: number, paymentType: string) => {
      if (
        quote?.topupAmount !== topupAmount ||
        quote.paymentType !== paymentType
      ) {
        return false
      }
      try {
        setProcessing(true)

        const isStripe = isStripePayment(paymentType)
        const amount = Math.floor(topupAmount)

        const response = isStripe
          ? await requestStripePayment({
              amount,
              payment_method: 'stripe',
            })
          : await requestPayment({
              amount,
              payment_method: paymentType,
              expected_pay_money: quote.money,
              expected_bonus_quota: quote.bonus_quota,
            })

        if (!isApiSuccess(response)) {
          handleServerError(response, i18next.t('Payment request failed'))
          return false
        }

        // Handle Stripe payment
        if (isStripe && response.data?.pay_link) {
          window.open(response.data.pay_link as string, '_blank')
          toast.success(i18next.t('Redirecting to payment page...'))
          return true
        }

        // Handle non-Stripe payment
        if (!isStripe && response.data) {
          const url = (response as unknown as { url?: string }).url
          if (url) {
            submitPaymentForm(url, response.data)
            toast.success(i18next.t('Redirecting to payment page...'))
            return true
          }
        }

        return false
      } catch (error) {
        handleServerError(error, i18next.t('Payment request failed'))
        return false
      } finally {
        if (quote.epay) setQuote(null)
        setProcessing(false)
      }
    },
    [quote]
  )

  return {
    quote,
    amount: quote ? Number(quote.money) : 0,
    calculating,
    processing,
    calculatePaymentAmount,
    processPayment,
  }
}
