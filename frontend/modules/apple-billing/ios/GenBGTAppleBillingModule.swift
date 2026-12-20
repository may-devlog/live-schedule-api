import ExpoModulesCore
import Foundation
import StoreKit

public class GenBGTAppleBillingModule: Module {
  private var updates: Task<Void, Never>?
  private var storefrontUpdates: Task<Void, Never>?

  public func definition() -> ModuleDefinition {
    Name("GenBGTAppleBilling")
    Events("transactionUpdated", "storefrontUpdated")

    OnStartObserving("transactionUpdated") { [weak self] in
      self?.updates = Task { [weak self] in
        for await result in Transaction.updates {
          guard case .verified(let transaction) = result else { continue }
          self?.sendEvent("transactionUpdated", Self.details(transaction))
        }
      }
    }

    OnStopObserving("transactionUpdated") { [weak self] in
      self?.updates?.cancel()
      self?.updates = nil
    }

    OnStartObserving("storefrontUpdated") { [weak self] in
      self?.storefrontUpdates = Task { [weak self] in
        for await storefront in Storefront.updates {
          self?.sendEvent("storefrontUpdated", ["countryCode": storefront.countryCode])
        }
      }
    }

    OnStopObserving("storefrontUpdated") { [weak self] in
      self?.storefrontUpdates?.cancel()
      self?.storefrontUpdates = nil
    }

    AsyncFunction("displayPrice") { (productId: String) async throws -> [String: Any]? in
      do {
        let products = try await Product.products(for: [productId])
#if DEBUG
        let ids = products.map(\.id).joined(separator: ", ")
        NSLog("[AppleBilling] StoreKit products for %@: %@", productId, ids.isEmpty ? "(none)" : ids)
#endif
        guard let product = products.first else { return nil }
        return [
          "displayPrice": product.displayPrice,
          "currencyCode": product.priceFormatStyle.currencyCode,
          "trialAvailable": await Self.offersMonthlyTrial(product)
        ]
      } catch {
#if DEBUG
        let storeError = error as NSError
        NSLog("[AppleBilling] StoreKit product lookup failed for %@: %@ (%ld): %@", productId, storeError.domain, storeError.code, storeError.localizedDescription)
#endif
        throw error
      }
    }

    // Identifies the Apple Account to GenBGT's server, which signs the trial override.
    AsyncFunction("appTransactionId") { () async -> String? in
      guard #available(iOS 16, *),
            case .verified(let transaction) = try? await AppTransaction.shared else {
        return nil
      }
      return transaction.appTransactionID
    }

    AsyncFunction("purchase") { (productId: String, accountToken: String, introOfferJws: String?) async throws -> [String: String] in
      guard let token = UUID(uuidString: accountToken),
            let product = try? await Product.products(for: [productId]).first,
            product.type == .autoRenewable else {
        return ["state": "not_started"]
      }
      do {
        return try await Self.purchase(product, token: token, introOfferJws: introOfferJws)
      } catch StoreKitError.userCancelled {
        return ["state": "cancelled"]
      }
    }

    AsyncFunction("purchases") { (restore: Bool) async throws -> [[String: String]] in
      if restore {
        try await AppStore.sync()
      }
      var purchases: [[String: String]] = []
      for await result in Transaction.unfinished {
        if case .verified(let transaction) = result {
          purchases.append(Self.details(transaction))
        }
      }
      if restore {
        for await result in Transaction.currentEntitlements {
          if case .verified(let transaction) = result {
            purchases.append(Self.details(transaction))
          }
        }
      }
      return purchases
    }

    AsyncFunction("finish") { (transactionId: String) async in
      for await result in Transaction.unfinished {
        if case .verified(let transaction) = result, String(transaction.id) == transactionId {
          await transaction.finish()
          return
        }
      }
    }
  }

  @MainActor
  private static func purchase(_ product: Product, token: UUID, introOfferJws: String?) async throws -> [String: String] {
    var options: Set<Product.PurchaseOption> = [.appAccountToken(token)]
    if let introOfferJws {
      options.insert(.introductoryOfferEligibility(compactJWS: introOfferJws))
    }
    switch try await product.purchase(options: options) {
    case .success(.verified(let transaction)):
      return details(transaction).merging(["state": "purchased"]) { current, _ in current }
    case .success(.unverified):
      throw BillingError.unverified
    case .pending:
      return ["state": "pending"]
    case .userCancelled:
      return ["state": "cancelled"]
    @unknown default:
      throw BillingError.unverified
    }
  }

  private static func offersMonthlyTrial(_ product: Product) async -> Bool {
    guard let subscription = product.subscription,
          let offer = subscription.introductoryOffer,
          offer.paymentMode == .freeTrial,
          offer.period.unit == .month, offer.period.value == 1, offer.periodCount == 1 else {
      return false
    }
    return await subscription.isEligibleForIntroOffer
  }

  private static func details(_ transaction: Transaction) -> [String: String] {
    let environment: String
    if #available(iOS 16, *) {
      environment = transaction.environment.rawValue
    } else {
      environment = transaction.environmentStringRepresentation
    }
    return [
      "id": String(transaction.id),
      "originalTransactionId": String(transaction.originalID),
      "productId": transaction.productID,
      "environment": environment
    ]
  }
}

private enum BillingError: Error {
  case unverified
}
