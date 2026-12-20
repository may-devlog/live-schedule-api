package expo.modules.googleplaybilling

import android.content.Context
import java.util.UUID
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
  companion object {
    private const val LAUNCH_UNCERTAIN = "launch_uncertain"
    private val processIdFormat = Regex("[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}")
    // Shared by module instances in this process, but changes after process death.
    private val processId = UUID.randomUUID().toString()
  }

  private fun purchaseRecovery() = (appContext.reactContext
    ?: throw CodedException("React context is unavailable"))
    .getSharedPreferences("genbgt_google_play_recovery", Context.MODE_PRIVATE)

  private fun recoveryKey(email: String, attemptId: String) = "${email.trim().lowercase()}:$attemptId"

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
              "priceAmountMicros" to phase.priceAmountMicros.toDouble(),
              "billingPeriod" to phase.billingPeriod,
              "billingCycleCount" to phase.billingCycleCount,
              "recurrenceMode" to phase.recurrenceMode
            )
          }
        )
      }
    }

    AsyncFunction("rememberUnlaunchedPurchase") { email: String, attemptId: String ->
      check(purchaseRecovery().edit().putString(recoveryKey(email, attemptId), processId).commit()) {
        "Could not record the Google Play purchase attempt"
      }
    }

    AsyncFunction("unlaunchedPurchasesAfterRestart") { email: String ->
      val prefix = recoveryKey(email, "")
      purchaseRecovery().all.mapNotNull { (key, value) ->
        // Only a process ID identifies a purchase known to be unlaunched.
        key.takeIf {
          it.startsWith(prefix) &&
            value is String && processIdFormat.matches(value) && value != processId
        }?.removePrefix(prefix)
      }
    }

    AsyncFunction("forgetUnlaunchedPurchase") { email: String, attemptId: String ->
      purchaseRecovery().edit().remove(recoveryKey(email, attemptId)).apply()
    }

    AsyncFunction("purchase") Coroutine { productId: String, offerToken: String, accountId: String, attemptId: String, email: String ->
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
        val billing = connectedClient()
        // Keep a reference for support if the process dies at the Play handoff.
        check(purchaseRecovery().edit().putString(recoveryKey(email, attemptId), LAUNCH_UNCERTAIN).commit()) {
          "Could not update the Google Play purchase attempt"
        }
        requireSuccess(billing.launchBillingFlow(activity, params))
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
