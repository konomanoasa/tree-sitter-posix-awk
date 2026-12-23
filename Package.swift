// swift-tools-version: 6.0

import PackageDescription

let package = Package(
  name: "TreeSitterPosixAwk",
  products: [
    .library(name: "TreeSitterPosixAwk", targets: ["TreeSitterPosixAwk"])
  ],
  dependencies: [
    .package(
      url: "https://github.com/tree-sitter/swift-tree-sitter", exact: "0.10.0")
  ],
  targets: [
    .target(
      name: "TreeSitterPosixAwk",
      path: ".",
      sources: ["src/parser.c", "src/scanner.c"],
      resources: [.copy("queries")],
      publicHeadersPath: "bindings/swift",
      cSettings: [.headerSearchPath("src")]
    ),
    .testTarget(
      name: "TreeSitterPosixAwkTests",
      dependencies: [
        "TreeSitterPosixAwk",
        .product(name: "SwiftTreeSitter", package: "swift-tree-sitter"),
      ],
      path: "test/swift",
      exclude: ["build.test.js"]
    ),
  ],
  cLanguageStandard: .c17
)
