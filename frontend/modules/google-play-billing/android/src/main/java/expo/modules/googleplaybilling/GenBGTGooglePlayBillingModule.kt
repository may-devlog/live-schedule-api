package expo.modules.googleplaybilling

import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import com.android.billingclient.api.queryProductDetails
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.coroutines.resume
import kotlin.coroutines.suspendCoroutine
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

class GenBGTGooglePlayBillingModule : Module() {
  private val connectionLock = Mutex()
  private var client: BillingClient? = null

  override fun definition() = ModuleDefinition {
    Name("GenBGTGooglePlayBilling")
    Events("onPurchaseUpdate")

    AsyncFunction("offers") Coroutine { productId: String ->
      val product = subscription(productId)
      product.subscriptionOfferDetails.orEmpty().map { offer ->
        mapOf(
          "basePlanId" to offer.basePlanId,
          "offerId" to offer.offerId,
          "offerToken" to offer.offerToken,
          "pricingPhases" to offer.pricingPhases.pricingPhaseList.map { phase ->
            mapOf(
              "formattedPrice" to phase.formattedPrice,
              "billingPeriod" to phase.billingPeriod,
              "billingCycleCount" to phase.billingCycleCount,
              "recurrenceMode" to phase.recurrenceMode
            )
          }
        )
      }
    }

    AsyncFunction("purchase") Coroutine { productId: String, offerToken: String, accountId: String, attemptId: String ->
      val product = subscription(productId)
      if (product.subscriptionOfferDetails.orEmpty().none { it.offerToken == offerToken }) {
        throw CodedException("The selected subscription offer is unavailable")
      }
      val item = BillingFlowParams.ProductDetailsParams.newBuilder()
        .setProductDetails(product)
        .setOfferToken(offerToken)
        .build()
      val params = BillingFlowParams.newBuilder()
        .setProductDetailsParamsList(listOf(item))
        .setObfuscatedAccountId(accountId)
        .setObfuscatedProfileId(attemptId)
        .build()
      withContext(Dispatchers.Main) {
        val activity = appContext.currentActivity
          ?: throw CodedException("There is no foreground activity")
        requireSuccess(connectedClient().launchBillingFlow(activity, params))
      }
    }

    AsyncFunction("purchases").Coroutine<List<Map<String, Any>>> {
      val params = QueryPurchasesParams.newBuilder()
        .setProductType(BillingClient.ProductType.SUBS)
        .build()
      val billing = connectedClient()
      val (result, purchases) = suspendCoroutine<Pair<BillingResult, List<Purchase>>> { continuation ->
        billing.queryPurchasesAsync(params) { result, purchases ->
          continuation.resume(result to purchases)
        }
      }
      requireSuccess(result)
      purchases.map(::serializePurchase)
    }

    OnDestroy {
      client?.endConnection()
      client = null
    }
  }

  private suspend fun connectedClient(): BillingClient = withContext(Dispatchers.Main) {
    connectionLock.withLock {
      val billing = client ?: createClient().also { client = it }
      if (!billing.isReady) {
        val result = suspendCoroutine<BillingResult> { continuation ->
          billing.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
              continuation.resume(result)
            }

            override fun onBillingServiceDisconnected() = Unit
          })
        }
        requireSuccess(result)
      }
      billing
    }
  }

  private fun createClient(): BillingClient {
    val context = appContext.reactContext ?: throw CodedException("React context is unavailable")
    return BillingClient.newBuilder(context)
      .enablePendingPurchases(
        PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
      )
      .enableAutoServiceReconnection()
      .setListener { result, purchases ->
        sendEvent(
          "onPurchaseUpdate",
          mapOf(
            "responseCode" to result.responseCode,
            "purchases" to purchases.orEmpty().map(::serializePurchase)
          )
        )
      }
      .build()
  }

  private suspend fun subscription(productId: String): ProductDetails {
    val item = QueryProductDetailsParams.Product.newBuilder()
      .setProductId(productId)
      .setProductType(BillingClient.ProductType.SUBS)
      .build()
    val params = QueryProductDetailsParams.newBuilder().setProductList(listOf(item)).build()
    val result = connectedClient().queryProductDetails(params)
    requireSuccess(result.billingResult)
    return result.productDetailsList.orEmpty().firstOrNull { it.productId == productId }
      ?: throw CodedException("The subscription product is unavailable")
  }

  private fun requireSuccess(result: BillingResult) {
    if (result.responseCode != BillingClient.BillingResponseCode.OK) {
      throw CodedException("Google Play Billing returned code ${result.responseCode}")
    }
  }

  private fun serializePurchase(purchase: Purchase): Map<String, Any> = mapOf(
    "purchaseToken" to purchase.purchaseToken,
    "productIds" to purchase.products,
    "purchaseState" to purchase.purchaseState,
    "attemptId" to purchase.accountIdentifiers?.obfuscatedProfileId.orEmpty()
  )
}
