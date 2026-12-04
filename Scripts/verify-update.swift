import CryptoKit
import Foundation

// Verify exactly the bytes that clients download with the public key embedded in their app.
let args = CommandLine.arguments
guard args.count == 4, let key = Data(base64Encoded: args[1]),
      let signature = Data(base64Encoded: args[3]) else {
    fputs("Expected a base64 public key, archive path, and base64 signature.\n", stderr)
    exit(2)
}
do {
    let verifier = try Curve25519.Signing.PublicKey(rawRepresentation: key)
    let archive = try Data(contentsOf: URL(fileURLWithPath: args[2]), options: .mappedIfSafe)
    guard verifier.isValidSignature(signature, for: archive) else {
        fputs("The update signature does not match the app's public key and archive.\n", stderr)
        exit(1)
    }
} catch {
    fputs("Could not verify update: \(error)\n", stderr)
    exit(1)
}
