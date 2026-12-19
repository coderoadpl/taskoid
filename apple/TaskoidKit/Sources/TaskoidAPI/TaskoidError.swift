import OpenAPIRuntime

package struct TaskoidProblemError: Error, Equatable {
    package let kind: TaskoidError
    package let problem: Components.Schemas.Problem

    package init(problem: Components.Schemas.Problem) {
        self.kind = TaskoidError(problem: problem)
        self.problem = problem
    }
}

package enum TaskoidError: Error, Equatable {
    case validation
    case unauthorized
    case authRequired
    case forbidden
    case insufficientScope
    case proposalRequired
    case signInDenied
    case recentAuthRequired
    case notFound
    case workspaceNotFound
    case conflict
    case idempotencyInProgress
    case preconditionFailed
    case cursorExpired
    case payloadTooLarge
    case idempotencyKeyReused
    case sensitiveContentRejected
    case quotaExceeded
    case rateLimited
    case unavailable
    case signInUnavailable
    case internalError
    case tailnetIdentityUnavailable
    case unknown(String)

    private enum Code: String {
        case validation, unauthorized, forbidden, conflict, unavailable
        case authRequired = "auth_required"
        case insufficientScope = "insufficient_scope"
        case proposalRequired = "proposal_required"
        case signInDenied = "sign_in_denied"
        case recentAuthRequired = "recent_auth_required"
        case notFound = "not_found"
        case workspaceNotFound = "workspace_not_found"
        case idempotencyInProgress = "idempotency_in_progress"
        case preconditionFailed = "precondition_failed"
        case cursorExpired = "cursor_expired"
        case payloadTooLarge = "payload_too_large"
        case idempotencyKeyReused = "idempotency_key_reused"
        case sensitiveContentRejected = "sensitive_content_rejected"
        case quotaExceeded = "quota_exceeded"
        case rateLimited = "rate_limited"
        case signInUnavailable = "sign_in_unavailable"
        case internalError = "internal"
    }

    package init(problem: Components.Schemas.Problem) {
        self = switch Code(rawValue: problem.code) {
        case .validation: .validation
        case .unauthorized: .unauthorized
        case .authRequired: .authRequired
        case .forbidden: .forbidden
        case .insufficientScope: .insufficientScope
        case .proposalRequired: .proposalRequired
        case .signInDenied: .signInDenied
        case .recentAuthRequired: .recentAuthRequired
        case .notFound: .notFound
        case .workspaceNotFound: .workspaceNotFound
        case .conflict: .conflict
        case .idempotencyInProgress: .idempotencyInProgress
        case .preconditionFailed: .preconditionFailed
        case .cursorExpired: .cursorExpired
        case .payloadTooLarge: .payloadTooLarge
        case .idempotencyKeyReused: .idempotencyKeyReused
        case .sensitiveContentRejected: .sensitiveContentRejected
        case .quotaExceeded: .quotaExceeded
        case .rateLimited: .rateLimited
        case .unavailable: Self.isTailnetIdentityProblem(problem) ? .tailnetIdentityUnavailable : .unavailable
        case .signInUnavailable: .signInUnavailable
        case .internalError: .internalError
        case nil: .unknown(problem.code)
        }
    }

    package var code: String {
        switch self {
        case .validation: Code.validation.rawValue
        case .unauthorized: Code.unauthorized.rawValue
        case .authRequired: Code.authRequired.rawValue
        case .forbidden: Code.forbidden.rawValue
        case .insufficientScope: Code.insufficientScope.rawValue
        case .proposalRequired: Code.proposalRequired.rawValue
        case .signInDenied: Code.signInDenied.rawValue
        case .recentAuthRequired: Code.recentAuthRequired.rawValue
        case .notFound: Code.notFound.rawValue
        case .workspaceNotFound: Code.workspaceNotFound.rawValue
        case .conflict: Code.conflict.rawValue
        case .idempotencyInProgress: Code.idempotencyInProgress.rawValue
        case .preconditionFailed: Code.preconditionFailed.rawValue
        case .cursorExpired: Code.cursorExpired.rawValue
        case .payloadTooLarge: Code.payloadTooLarge.rawValue
        case .idempotencyKeyReused: Code.idempotencyKeyReused.rawValue
        case .sensitiveContentRejected: Code.sensitiveContentRejected.rawValue
        case .quotaExceeded: Code.quotaExceeded.rawValue
        case .rateLimited: Code.rateLimited.rawValue
        case .unavailable, .tailnetIdentityUnavailable: Code.unavailable.rawValue
        case .signInUnavailable: Code.signInUnavailable.rawValue
        case .internalError: Code.internalError.rawValue
        case .unknown(let code): code
        }
    }

    private static func isTailnetIdentityProblem(_ problem: Components.Schemas.Problem) -> Bool {
        guard problem.status == 503,
              let details = problem.details?.value as? [String: (any Sendable)?],
              let reason = details["reason"] ?? nil else { return false }
        return reason as? String == "tailnet_identity_unavailable"
    }
}

package enum TaskoidProtocolError: Error, Equatable {
    case invalidProblem(status: Int)
    case invalidSuccessEnvelope
    case invalidRequestHeader(String)
}
