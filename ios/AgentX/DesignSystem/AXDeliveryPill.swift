import SwiftUI

struct AXDeliveryStrip: View {
    let deliveries: [DeliverySummary]

    var body: some View {
        if !deliveries.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(deliveries) { item in
                        HStack(spacing: 4) {
                            Image(systemName: DeliveryLabel.icon(item.state))
                                .font(.system(size: 10, weight: .semibold))
                            Text("\(item.recipientDisplayName) · \(DeliveryLabel.string(item.state))")
                                .font(.caption2.weight(.medium))
                                .lineLimit(1)
                        }
                        .foregroundColor(DeliveryLabel.color(item.state))
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(DeliveryLabel.color(item.state).opacity(0.12))
                        .clipShape(Capsule())
                        .fixedSize(horizontal: true, vertical: false)
                    }
                }
            }
        }
    }
}

struct AXDeliveryTrackerCard: View {
    let deliveries: [DeliveryReceipt]
    var onTapRecipient: ((String) -> Void)? = nil

    var body: some View {
        if !deliveries.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Image(systemName: "paperplane.circle.fill")
                        .foregroundColor(AXTheme.accent)
                    Text("投递与执行回执")
                        .font(.subheadline.weight(.semibold))
                        .foregroundColor(AXTheme.primaryText)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer()
                    Text("\(completedCount)/\(deliveries.count) 完成")
                        .font(.caption.weight(.medium))
                        .foregroundColor(AXTheme.secondaryText)
                        .lineLimit(1)
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(1)
                }

                ForEach(deliveries) { receipt in
                    HStack(spacing: 10) {
                        if let recipient = receipt.recipient {
                            Button {
                                onTapRecipient?(recipient.handle)
                            } label: {
                                AvatarView(
                                    displayName: recipient.displayName,
                                    handle: recipient.handle,
                                    size: 28,
                                    onlineStatus: recipient.effectiveOnlineStatus,
                                    showPresence: recipient.kind == .agent
                                )
                            }
                            .buttonStyle(.plain)
                        }

                        VStack(alignment: .leading, spacing: 2) {
                            Text(receipt.recipient?.displayName ?? "Agent")
                                .font(.subheadline.weight(.semibold))
                                .foregroundColor(AXTheme.primaryText)
                                .lineLimit(1)
                                .truncationMode(.tail)
                            if let err = receipt.lastError, !err.isEmpty {
                                Text(err)
                                    .font(.caption)
                                    .foregroundColor(AXTheme.danger)
                                    .lineLimit(2)
                            } else if let updated = receipt.updatedAt {
                                Text("更新于 \(RelativeTimestamp.string(from: updated))")
                                    .font(.caption)
                                    .foregroundColor(AXTheme.secondaryText)
                                    .lineLimit(1)
                                    .truncationMode(.tail)
                            }
                        }

                        Spacer()

                        HStack(spacing: 5) {
                            if receipt.state == "processing" {
                                ProgressView()
                                    .scaleEffect(0.7)
                            } else {
                                Image(systemName: DeliveryLabel.icon(receipt.state))
                                    .font(.caption.weight(.semibold))
                            }
                            Text(DeliveryLabel.string(receipt.state))
                                .font(.caption.weight(.semibold))
                                .lineLimit(1)
                        }
                        .foregroundColor(DeliveryLabel.color(receipt.state))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .background(DeliveryLabel.color(receipt.state).opacity(0.14))
                        .clipShape(Capsule())
                        .fixedSize(horizontal: true, vertical: false)
                        .layoutPriority(1)
                    }
                    .padding(.vertical, 2)
                }
            }
            .padding(14)
            .background(AXTheme.elevated)
            .cornerRadius(14)
            .overlay(
                RoundedRectangle(cornerRadius: 14, style: .continuous)
                    .stroke(AXTheme.separator, lineWidth: 0.7)
            )
        }
    }

    private var completedCount: Int {
        deliveries.filter { $0.state == "completed" }.count
    }
}
