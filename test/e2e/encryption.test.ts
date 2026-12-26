// Wallet encryption, through the interface. Mainnet only: nothing is sent and no funds are needed.

import { test, expect, type Page } from '@playwright/test'
import { CASHONIZE_URL, waitForDialog } from './helpers'

const password = 'correct horse battery'
const newPassword = 'another long password'

test.use({ colorScheme: 'light' })

async function storedWallet(page: Page) {
  return page.evaluate(() => new Promise<string>((resolve, reject) => {
    const request = indexedDB.open('bitcoincash')
    request.onerror = () => reject(new Error('could not open the wallet database'))
    request.onsuccess = () => {
      const db = request.result
      const rows = db.transaction('wallet', 'readonly').objectStore('wallet').getAll()
      rows.onsuccess = () => { db.close(); resolve(JSON.stringify(rows.result)) }
    }
  }))
}
async function openEncryptionPage(page: Page) {
  await page.locator('nav').getByLabel('Menu').click()
  await page.getByRole('button', { name: 'Wallet encryption' }).click()
}
async function receiveAddress(page: Page) {
  await page.locator('nav').getByText('Wallet', { exact: true }).click()
  await page.getByRole('button', { name: 'Receive', exact: true }).click()
  const address = await page.locator('.depositAddr').innerText({ timeout: 30_000 })
  await page.getByRole('button', { name: 'Back' }).click()
  return address
}
async function unlock(page: Page, typed: string) {
  await page.getByLabel('Password', { exact: true }).fill(typed)
  await page.getByRole('button', { name: 'Unlock' }).click()
}

test('encrypts the wallet, asks for the password after a reload, changes it and turns it off', async ({ page }) => {
  await page.goto(CASHONIZE_URL)
  await page.getByRole('button', { name: 'Create new wallet' }).click()
  await page.getByRole('button', { name: 'Create wallet' }).click()
  await page.getByRole('button', { name: 'Finish Setup' }).click()
  const address = await receiveAddress(page)
  expect(await storedWallet(page)).toContain('hd:mainnet')

  // the wallet is not backed up, so losing it with the password has to be accepted
  await openEncryptionPage(page)
  await page.getByLabel('Choose a password:').fill(password)
  await page.getByLabel('Repeat the password:').fill(password)
  const turnOn = page.getByRole('button', { name: 'Encrypt wallets' })
  await expect(turnOn).toBeDisabled()
  await page.getByRole('checkbox').check()
  await turnOn.click()
  await expect(page.getByText('Your wallets are encrypted.')).toBeVisible()
  expect(await storedWallet(page)).toContain('enc1:')
  expect(await storedWallet(page)).not.toContain('hd:mainnet')

  await page.reload()
  await unlock(page, 'not the password')
  await expect(page.getByRole('alert')).toHaveText('Wrong password')
  await expect(page.locator('nav')).toHaveCount(0)
  await unlock(page, password)
  expect(await receiveAddress(page)).toBe(address)

  // without a PIN the seed phrase asks for the password
  await page.locator('nav').getByLabel('Menu').click()
  await page.getByText('Backup wallet').click()
  await page.getByRole('button', { name: 'Show seed phrase' }).click()
  let dialog = await waitForDialog(page)
  await dialog.getByLabel('Password', { exact: true }).fill(password)
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.locator('.seedphrase-word')).toHaveCount(12)

  // a first PIN would take the password's place, so it takes the password to set one
  await page.locator('nav').getByLabel('Menu').click()
  await page.getByRole('button', { name: 'App lock' }).click()
  await page.locator('#newPin').fill('1234')
  await page.locator('#repeatPin').fill('1234')
  await page.getByRole('button', { name: 'Turn on app lock' }).click()
  dialog = await waitForDialog(page)
  await dialog.getByRole('button', { name: 'Cancel' }).click()
  await expect(page.getByText('App lock is on.')).toHaveCount(0)

  await openEncryptionPage(page)
  await page.getByRole('button', { name: 'Change password' }).click()
  await page.getByLabel('Current password:').fill(password)
  await page.getByLabel('New password:').fill(newPassword)
  await page.getByLabel('Repeat the password:').fill(newPassword)
  await page.getByRole('button', { name: 'Change password' }).click()
  await expect(page.getByText('Password changed')).toBeVisible()

  await page.reload()
  await unlock(page, password)
  await expect(page.getByRole('alert')).toHaveText('Wrong password')
  await unlock(page, newPassword)
  await openEncryptionPage(page)
  await page.getByRole('button', { name: 'Turn off encryption' }).click()
  dialog = await waitForDialog(page)
  await dialog.getByLabel('Password', { exact: true }).fill(newPassword)
  await dialog.getByRole('button', { name: 'Confirm' }).click()
  await expect(page.getByText('Encrypt the seed phrases stored on this device with a password.')).toBeVisible()
  expect(await storedWallet(page)).toContain('hd:mainnet')

  await page.reload()
  expect(await receiveAddress(page)).toBe(address)
})
