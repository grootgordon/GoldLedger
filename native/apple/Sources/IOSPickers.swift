#if os(iOS)
import SwiftUI
import PhotosUI
import AVFoundation
import UniformTypeIdentifiers

struct PickerSource: Identifiable {
    enum Kind { case library, camera }
    let id = UUID()
    let kind: Kind
    let session: UUID
}

struct LibraryPicker: UIViewControllerRepresentable {
    let limit: Int
    let completion: ([PHPickerResult]) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(completion) }

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var settings = PHPickerConfiguration()
        settings.selectionLimit = max(1, min(limit, 9))
        settings.filter = .images
        settings.preferredAssetRepresentationMode = .current
        let picker = PHPickerViewController(configuration: settings)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: PHPickerViewController, context: Context) {}

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        var completion: (([PHPickerResult]) -> Void)?

        init(_ completion: @escaping ([PHPickerResult]) -> Void) { self.completion = completion }

        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            let handler = completion
            completion = nil
            handler?(results)
        }
    }

    /// Load one original at a time. The provider's temporary URL is valid only inside its callback.
    static func read(_ items: [PHPickerResult]) async throws -> [Photo] {
        var result = [Photo]()
        for item in items {
            try Task.checkCancellation()
            let provider = item.itemProvider
            let formats = [UTType.jpeg, .png, .webP].map(\.identifier)
            guard let type = provider.registeredTypeIdentifiers.first(where: { formats.contains($0) }) else {
                throw Photo.unsupported
            }
            let photo: Photo = try await withCheckedThrowingContinuation { continuation in
                provider.loadFileRepresentation(forTypeIdentifier: type) { url, _ in
                    do {
                        guard let url = url else { throw Photo.unavailable }
                        continuation.resume(returning: try Photo.selected(Photo.read(url), source: "照片"))
                    } catch { continuation.resume(throwing: error) }
                }
            }
            result.append(photo)
            try Photo.ensureRoom(result)
        }
        return result
    }
}

struct CameraPicker: UIViewControllerRepresentable {
    let completion: (Data?) -> Void

    static func permission() async -> Bool {
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: return true
        case .notDetermined: return await AVCaptureDevice.requestAccess(for: .video)
        default: return false
        }
    }

    func makeCoordinator() -> Coordinator { Coordinator(completion) }

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.cameraCaptureMode = .photo
        picker.allowsEditing = false
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        var completion: ((Data?) -> Void)?

        init(_ completion: @escaping (Data?) -> Void) { self.completion = completion }

        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            let handler = completion
            completion = nil
            handler?(nil)
        }

        func imagePickerController(_ picker: UIImagePickerController,
                                   didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            let handler = completion
            completion = nil
            let image = info[.originalImage] as? UIImage
            handler?(image?.jpegData(compressionQuality: 0.94))
        }
    }
}
#endif
