import { parseUrl } from "@sidesloth/actions/url";

// Sites of banks and payment services, where the reader does everything
// themselves. It can never be complete, which the privacy notes say; a form
// that asks for a card number is treated the same wherever it is.
const DOMAINS = new Set(
  // China
  (
    "icbc.com.cn ccb.com ccb.cn abchina.com abchina.com.cn boc.cn bankofchina.com bankcomm.com cmbchina.com " +
    "psbc.com spdb.com.cn cib.com.cn citicbank.com cebbank.com cmbc.com.cn pingan.com pingan.com.cn hxb.com.cn " +
    "cgbchina.com.cn czbank.com cbhb.com.cn hfbank.com.cn bankofbeijing.com.cn bosc.cn nbcb.com.cn jsbchina.cn " +
    "njcb.com.cn webank.com mybank.cn alipay.com alipayplus.com tenpay.com pay.weixin.qq.com wx.tenpay.com " +
    "unionpay.com unionpayintl.com 95516.com jdpay.com pay.jd.com 99bill.com lakala.com " +
    // Hong Kong, Japan, Singapore
    "bochk.com hangseng.com hkbea.com za.group dbs.com dbs.com.hk dbs.com.sg ocbc.com uob.com.sg mufg.jp smbc.co.jp " +
    "mizuhobank.co.jp rakuten-bank.co.jp jp-bank.japanpost.jp paypay.ne.jp " +
    // United States and Canada
    "chase.com bankofamerica.com wellsfargo.com citi.com citibank.com capitalone.com usbank.com pnc.com truist.com " +
    "td.com ally.com americanexpress.com discover.com schwab.com fidelity.com vanguard.com etrade.com robinhood.com " +
    "rbcroyalbank.com scotiabank.com bmo.com cibc.com " +
    // Europe and Australia
    "hsbc.com hsbc.co.uk hsbc.com.hk hsbc.com.cn barclays.co.uk lloydsbank.com natwest.com santander.co.uk " +
    "santander.com monzo.com starlingbank.com revolut.com n26.com ing.com ing.de ing.nl deutsche-bank.de " +
    "commerzbank.de sparkasse.de bnpparibas.com bnpparibas.net societegenerale.fr credit-agricole.fr bbva.es " +
    "bbva.com caixabank.es unicredit.it intesasanpaolo.com rabobank.nl abnamro.nl ubs.com commbank.com.au " +
    "westpac.com.au anz.com nab.com.au " +
    // Payment services and exchanges
    "paypal.com stripe.com link.com pay.google.com payments.google.com wallet.google.com pay.amazon.com venmo.com " +
    "cash.app squareup.com adyen.com klarna.com afterpay.com affirm.com wise.com payoneer.com westernunion.com " +
    "skrill.com braintreegateway.com worldpay.com checkout.com binance.com coinbase.com okx.com kraken.com"
  ).split(" "),
);

export function isBank(url: string) {
  const labels = parseUrl(url)?.hostname.split(".") ?? [];
  return labels.some((_, i) => DOMAINS.has(labels.slice(i).join(".")));
}
