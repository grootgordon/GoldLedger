import UIKit
import Capacitor

final class LedgerViewController: CAPBridgeViewController {
    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        bridge?.registerPluginInstance(GoldChoicesPlugin())
        bridge?.registerPluginInstance(GoldSessionPlugin())
    }
}

@objc(GoldChoicesPlugin)
final class GoldChoicesPlugin: CAPPlugin, CAPBridgedPlugin, UIPopoverPresentationControllerDelegate {
    let identifier = "GoldChoicesPlugin"
    let jsName = "GoldChoices"
    let pluginMethods = [CAPPluginMethod(name: "show", returnType: CAPPluginReturnPromise)]
    private weak var active: UIAlertController?
    private var pending: CAPPluginCall?

    private func finish(_ sheet: UIAlertController?, index: Int) {
        guard let sheet = sheet, sheet === active else { return }
        let call = pending
        pending = nil
        active = nil
        call?.resolve(["index": index])
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finish(presentationController.presentedViewController as? UIAlertController, index: -1)
    }

    @objc func show(_ call: CAPPluginCall) {
        DispatchQueue.main.async {
            guard let host = self.bridge?.viewController, host.view.window != nil,
                  host.presentedViewController == nil, self.pending == nil,
                  let items = call.getArray("items", String.self), !items.isEmpty else {
                call.reject("Dialog unavailable")
                return
            }
            let destructive = call.getBool("destructive") ?? false
            let selected = call.getInt("selected") ?? -1
            let sheet = UIAlertController(title: call.getString("title"), message: call.getString("message"),
                                          preferredStyle: destructive ? .alert : .actionSheet)
            for (index, item) in items.enumerated() {
                let label = index == selected ? "✓ " + item : item
                sheet.addAction(UIAlertAction(title: label, style: destructive ? .destructive : .default) {
                    [weak self, weak sheet] _ in self?.finish(sheet, index: index)
                })
            }
            sheet.addAction(UIAlertAction(title: call.getString("cancel") ?? "取消", style: .cancel) {
                [weak self, weak sheet] _ in self?.finish(sheet, index: -1)
            })
            if let popover = sheet.popoverPresentationController {
                let bounds = host.view.bounds
                popover.sourceView = host.view
                popover.sourceRect = CGRect(x: bounds.width * CGFloat(call.getDouble("x") ?? 0.5),
                                            y: bounds.height * CGFloat(call.getDouble("y") ?? 0.5),
                                            width: 1, height: 1)
                popover.delegate = self
            }
            self.pending = call
            self.active = sheet
            host.present(sheet, animated: true)
        }
    }
}
