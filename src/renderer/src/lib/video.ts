/** OpenRouter bills in USD whatever the interface language is. */
export function formatUsd(amount: number, language: string): string {
  return new Intl.NumberFormat(language === 'default' ? 'en' : language, {
    style: 'currency',
    currency: 'USD'
  }).format(amount)
}
