import SwiftUI
import ImageIO
import UniformTypeIdentifiers

struct Photo: Identifiable {
    static let maxBytes = 10 * 1_024 * 1_024
    static let unsupported = Issue("请选择 PNG、JPEG 或静态 WebP 原图。其他格式请先在系统中另存为支持的格式。", .images)
    static let tooLarge = Issue("单张图片不能超过 10 MiB，长宽不能超过 8192 像素，总计最多 3200 万像素。", .images)
    static let unavailable = Issue("图片无法读取，请重新选择或从文件中添加。", .images)

    let id = UUID()
    let source: String
    let original: String
    let miniature: CGImage
    let info: String

    private static func inspect(_ data: Data, newUpload: Bool) throws -> (CGImageSource, String, Int, Int) {
        guard !data.isEmpty, data.count <= maxBytes else { throw tooLarge }
        let options = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let image = CGImageSourceCreateWithData(data as CFData, options),
              CGImageSourceGetCount(image) == 1, CGImageSourceGetStatus(image) == .statusComplete,
              let uti = CGImageSourceGetType(image) as String?,
              let properties = CGImageSourceCopyPropertiesAtIndex(image, 0, options) as? [CFString: Any],
              let width = properties[kCGImagePropertyPixelWidth] as? Int,
              let height = properties[kCGImagePropertyPixelHeight] as? Int else { throw unsupported }
        let mime: String
        switch uti {
        case UTType.png.identifier: mime = "image/png"
        case UTType.jpeg.identifier: mime = "image/jpeg"
        case UTType.webP.identifier: mime = "image/webp"
        default: throw unsupported
        }
        // Prior uploads can be larger than the current limits. Cap decoding independently
        // and make a bounded preview without replacing the original payload.
        let side = newUpload ? 8_192 : 20_000
        let pixels = newUpload ? 32_000_000 : 100_000_000
        guard (1...side).contains(width), (1...side).contains(height), width * height <= pixels else {
            throw newUpload ? tooLarge : Issue("原图尺寸过大，无法安全预览。")
        }
        return (image, mime, width, height)
    }

    private static func preview(_ source: CGImageSource, side: Int) throws -> CGImage {
        let parameters: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: side,
            kCGImageSourceShouldCacheImmediately: true
        ]
        guard let preview = CGImageSourceCreateThumbnailAtIndex(source, 0, parameters as CFDictionary) else {
            throw unavailable
        }
        return preview
    }

    static func readable(_ data: Data) throws -> CGImage {
        let (source, _, _, _) = try inspect(data, newUpload: false)
        return try preview(source, side: 3_072)
    }

    static func verifiedOriginal(_ data: Data, mime: String, chars: Int) throws -> Data {
        guard !data.isEmpty, data.count <= maxBytes,
              ("data:" + mime + ";base64,").utf8.count + (data.count + 2) / 3 * 4 == chars else {
            throw Issue("凭证长度与原单不符，请重新读取原图。")
        }
        let (_, detected, _, _) = try inspect(data, newUpload: false)
        guard detected == mime else { throw Issue("凭证格式与原单不符，请重新读取原图。") }
        return data
    }

    static func selected(_ data: Data, source: String) throws -> Photo {
        let (image, mime, width, height) = try inspect(data, newUpload: true)
        let preview = try preview(image, side: 360)
        let bytes = "data:" + mime + ";base64," + data.base64EncodedString()
        return Photo(source: source, original: bytes, miniature: preview,
                     info: "\(width) × \(height) 像素 · \(max(1, data.count / 1_024)) KiB")
    }

    static func read(_ url: URL) throws -> Data {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }
        guard url.isFileURL,
              (try? url.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile) == true,
              let handle = try? FileHandle(forReadingFrom: url) else { throw unavailable }
        defer { try? handle.close() }
        var bytes = Data()
        while let chunk = try handle.read(upToCount: min(maxBytes + 1 - bytes.count, 262_144)),
              !chunk.isEmpty {
            guard bytes.count + chunk.count <= maxBytes else { throw tooLarge }
            bytes.append(chunk)
        }
        guard !bytes.isEmpty else { throw unavailable }
        return bytes
    }

    func selectedPreview() throws -> CGImage {
        guard let separator = original.firstIndex(of: ","),
              let data = Data(base64Encoded: String(original[original.index(after: separator)...])) else {
            throw Self.unavailable
        }
        return try Self.readable(data)
    }

    static func ensureRoom(_ photos: [Photo]) throws {
        guard photos.count <= 9 else { throw Issue("一次最多补 9 张图，请分批添加。", .images) }
        let encoded = photos.reduce(0) { $0 + $1.original.utf8.count }
        guard encoded < 32 * 1_024 * 1_024 else {
            throw Issue("图片合计过大，请先补一部分，再补剩下的。", .images)
        }
    }
}

private struct PictureZoom: View {
    @State private var zoom: CGFloat = 1
    @GestureState private var pinch: CGFloat = 1
    var style = Style()
    let image: CGImage

    private func clamped(_ scale: CGFloat) -> CGFloat { max(1, min(scale, 6)) }

    var body: some View {
        VStack(spacing: 12) {
            GeometryReader { frame in
                let size = frame.size
                let scale = clamped(zoom * pinch)
                ScrollView([.horizontal, .vertical]) {
                    Image(decorative: image, scale: 1)
                        .resizable().scaledToFit()
                        .frame(width: size.width * scale, height: size.height * scale)
                        .gesture(MagnificationGesture(minimumScaleDelta: 0.04)
                            .updating($pinch) { value, state, _ in state = value }
                            .onEnded { zoom = clamped(zoom * $0) })
                        .accessibilityLabel("凭证图片")
                }
                .background(Color.black.opacity(0.86))
            }
            HStack(spacing: 16) {
                Button { zoom = clamped(zoom / 1.5) } label: {
                    Image(systemName: "minus.magnifyingglass").font(style.title)
                        .frame(minWidth: style.height, minHeight: style.height)
                }
                .accessibilityLabel("缩小图片").disabled(zoom <= 1)
                Button("适合屏幕") { zoom = 1 }.font(style.body)
                Button { zoom = clamped(zoom * 1.5) } label: {
                    Image(systemName: "plus.magnifyingglass").font(style.title)
                        .frame(minWidth: style.height, minHeight: style.height)
                }
                .accessibilityLabel("放大图片").disabled(zoom >= 6)
            }
            .buttonStyle(.borderless)
            .padding(.bottom, 12)
        }
    }
}

extension LedgerStore {
    func originalPreview(_ file: Evidence) async throws -> CGImage {
        guard let ledger = book, ledger.memberRole.canWrite else { throw Issue.denied }
        let session = epoch
        let view = presentation
        let data = try await authorized { try await $0.original(file) }
        let image = try await Task.detached(priority: .userInitiated) { try Photo.readable(data) }.value
        try Task.checkCancellation()
        guard session == epoch, view == presentation, !resuming else { throw CancellationError() }
        let revision = try await authorized { try await $0.revision() }
        guard view == presentation, !resuming else { throw CancellationError() }
        guard revision >= ledger.revision else { throw Issue.malformed }
        return image
    }
}

struct PictureSheet: View {
    @Environment(\.dismiss) private var dismiss
    @EnvironmentObject private var store: LedgerStore
    @State private var picture: CGImage?
    @State private var issue: Issue?
    @State private var attempt = UUID()
    var local: Photo?
    var evidence: Evidence?

    private func load() async {
        let epoch = store.epoch
        let id = attempt
        issue = nil
        do {
            let image: CGImage
            if let local = local {
                image = try await Task.detached(priority: .userInitiated) { try local.selectedPreview() }.value
            } else if let file = evidence {
                image = try await store.originalPreview(file)
            } else { throw Issue.denied }
            guard epoch == store.epoch, attempt == id, !Task.isCancelled else { return }
            picture = image
        } catch is CancellationError {
            return
        } catch {
            guard epoch == store.epoch, attempt == id, !Task.isCancelled else { return }
            issue = error.explanation
        }
    }

    var body: some View {
        NativeSheet(local != nil ? "核对选图" : "凭证原图", cancel: { dismiss() }) {
            if let image = picture {
                PictureZoom(image: image)
            } else if let problem = issue {
                AppPage {
                    Notice(problem.message, tone: .problem)
                    ActionButton("重新读取") { attempt = UUID() }
                }
            } else {
                BusyLine("正在读取凭证…")
            }
        }
        .task(id: store.resuming ? nil : attempt) {
            if !store.resuming && picture == nil { await load() }
        }
    }
}

struct PhotoEditor: View {
    @State private var photos: [Photo] = []
    @State private var issue: Issue?
    @State private var importing = false
    @State private var preview: Photo?
    @State private var ticket = UUID()
    @State private var loading = false
    @State private var note = ""
    @EnvironmentObject private var store: LedgerStore
    #if os(iOS)
    @State private var source: PickerSource?
    @State private var checkingCamera = false
    #endif
    var style = Style()
    let book: Ledger
    let row: Entry
    let payment: Int

    @MainActor private func begin(_ load: @escaping () async throws -> [Photo]) {
        guard !loading else { return }
        let session = store.epoch
        let id = UUID()
        ticket = id
        loading = true
        issue = nil
        Task {
            do {
                let additions = try await load()
                guard id == ticket && session == store.epoch else { return }
                try Photo.ensureRoom(photos + additions)
                photos += additions
            } catch {
                guard id == ticket && session == store.epoch else { return }
                if (error as? CocoaError)?.code != .userCancelled {
                    issue = error as? Issue ?? Photo.unavailable
                }
            }
            if ticket == id { loading = false }
        }
    }

    private func picked(_ result: Result<[URL], Error>) {
        begin {
            let urls = try result.get()
            guard urls.count <= 9 else { throw Issue("一次最多补 9 张图。", .images) }
            return try await Task.detached(priority: .userInitiated) {
                var chosen = [Photo]()
                for url in urls {
                    let photo = try Photo.selected(Photo.read(url), source: "文件")
                    chosen.append(photo)
                    try Photo.ensureRoom(chosen)
                }
                return chosen
            }.value
        }
    }

    @ViewBuilder private var sourceButtons: some View {
        #if os(iOS)
        ActionButton("从照片选择", symbol: "photo.on.rectangle", kind: .secondary) {
            source = PickerSource(kind: .library, session: store.epoch)
        }
        if UIImagePickerController.isSourceTypeAvailable(.camera) {
            ActionButton("拍摄 JPEG 凭证", symbol: "camera", kind: .secondary) {
                guard !checkingCamera else { return }
                checkingCamera = true
                let id = ticket
                let session = store.epoch
                Task {
                    let allowed = await CameraPicker.permission()
                    checkingCamera = false
                    guard id == ticket, session == store.epoch, !loading, !importing, source == nil,
                          preview == nil else { return }
                    if allowed && UIImagePickerController.isSourceTypeAvailable(.camera) {
                        source = PickerSource(kind: .camera, session: session)
                    }
                    else { issue = Issue("无法使用相机。请在系统设置里允许拍摄，或从照片和文件添加。") }
                }
            }
        }
        #endif
        ActionButton("从文件选择", symbol: "folder", kind: .secondary) { importing = true }
    }

    private var choices: some View {
        Group {
            if loading { BusyLine("正在读取图片…") }
            else if photos.count < 9 { sourceButtons }
            if let issue = issue { Notice(issue.message, tone: .problem) }
        }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.png, .jpeg, .webP],
                      allowsMultipleSelection: true) { picked($0) }
        #if os(iOS)
        .disabled(checkingCamera)
        .fullScreenCover(item: $source) { choice in
            switch choice.kind {
            case .library:
                LibraryPicker(limit: 9 - photos.count) { items in
                    guard source?.id == choice.id, store.epoch == choice.session else { return }
                    source = nil
                    if !items.isEmpty { begin { try await LibraryPicker.read(items) } }
                }
            case .camera:
                CameraPicker { data in
                    guard source?.id == choice.id, store.epoch == choice.session else { return }
                    source = nil
                    if let data = data {
                        begin {
                            try await Task.detached(priority: .userInitiated) {
                                [try Photo.selected(data, source: "拍照")]
                            }.value
                        }
                    }
                }
                .ignoresSafeArea()
            }
        }
        #endif
    }

    private func thumbnail(_ photo: Photo, _ index: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button { preview = photo } label: {
                VStack(alignment: .leading, spacing: 8) {
                    Image(decorative: photo.miniature, scale: 1)
                        .resizable().scaledToFit().frame(maxHeight: 150)
                    Text("第 \(index + 1) 张 · 点开核对").font(style.strong)
                    Text(photo.info).font(style.small).foregroundColor(style.secondary)
                }
            }
            .buttonStyle(.plain)
            Button("移除第 \(index + 1) 张", role: .destructive) {
                photos.removeAll { $0.id == photo.id }
                issue = nil
            }
            .buttonStyle(.bordered).controlSize(.large)
        }
    }

    private func prepare(_ snapshot: DraftSnapshot) throws -> Review {
        guard let selected = snapshot.row else { throw Issue.changed }
        guard !loading else { throw Issue("请等选图完成再核对。") }
        let memo = try note.checked(.note, label: "说明", limit: 120, required: false)
        let images = photos.map {
            NewImage(type: selected.attachmentTitle(at: payment), src: $0.source, note: memo, bytes: $0.original)
        }
        return try selected.attachmentReview(images: images, payment: payment, book: snapshot.book)
    }

    var body: some View {
        Editor("补充凭证", book: book, row: row, dirty: !photos.isEmpty || !note.isEmpty,
               next: "核对凭证", prepare: { try prepare($0) }) { context in
            Surface {
                Facts([Fact("原单", row.id), Fact("归属", row.attachmentTitle(at: payment))])
                Text("每次最多 9 张，单张不超过 10 MiB。仅支持 PNG、JPEG 和静态 WebP。")
                    .font(style.small).foregroundColor(style.secondary)
                Text("将保存所选原图，可能包含位置等信息，请先检查。")
                    .font(style.small).foregroundColor(style.secondary)
                choices
            }
            .id(InputField.images)
            if !photos.isEmpty {
                Surface {
                    ForEach(Array(photos.enumerated()), id: \.element.id) { index, photo in
                        if index > 0 { Divider() }
                        thumbnail(photo, index)
                    }
                    Input("凭证说明（选填）", text: $note, field: .note, focus: context.focus, problem: context.issue)
                }
                .sheet(item: $preview) { photo in PictureSheet(local: photo) }
            }
        }
        .onDisappear { ticket = UUID() }
    }
}
