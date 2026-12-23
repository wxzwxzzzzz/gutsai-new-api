package model

import (
	"encoding/hex"

	"github.com/QuantumNous/new-api/common"
	"gorm.io/gorm"
	"gorm.io/gorm/clause"
)

const RegistrationIPLimitOption = "RegistrationIPLimitEnabled"

var ErrRegistrationIPLimit = common.NewMessage("Registration is unavailable from this network. Please contact the administrator.")

// One row per canonical address, independent of the account lifecycle.
// Marker identifies the transaction that created a new claim.
type RegistrationIPClaim struct {
	Digest string `json:"-" gorm:"type:varchar(64);primaryKey"`
	Marker string `json:"-" gorm:"type:varchar(32);not null"`
}

func normalizedRegistrationIP(address string) string {
	ip := common.ParseIP(address)
	if ip == nil || ip.IsUnspecified() || ip.IsMulticast() {
		return ""
	}
	return ip.String()
}

func registrationIPDigest(address string) string {
	return hex.EncodeToString(common.Sha256Raw([]byte(address)))
}

// Include disabled and soft-deleted users. Older versions may have written
// additional addresses while rolled back, or the same address multiple times.
func InitializeRegistrationIPClaims() error {
	var users []User
	return DB.Unscoped().Select("id", "registration_ip").Where("registration_ip <> ?", "").
		FindInBatches(&users, 400, func(tx *gorm.DB, _ int) error {
			claims := make([]RegistrationIPClaim, 0, len(users))
			for i := range users {
				if ip := normalizedRegistrationIP(users[i].RegistrationIP); ip != "" {
					claims = append(claims, RegistrationIPClaim{Digest: registrationIPDigest(ip)})
				}
			}
			if len(claims) == 0 {
				return nil
			}
			return tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&claims).Error
		}).Error
}

// RegisterWithTx is the self-service entry point. Callers include the initial
// token or provider binding in this transaction and only issue rewards after commit.
func (user *User) RegisterWithTx(tx *gorm.DB, inviterID int) error {
	user.RegistrationIP = normalizedRegistrationIP(user.RegistrationIP)
	if user.RegistrationIP != "" {
		// Write first so even a concurrent signup with the limit off is recorded.
		claim := RegistrationIPClaim{Digest: registrationIPDigest(user.RegistrationIP), Marker: common.GetUUID()}
		if err := tx.Clauses(clause.OnConflict{DoNothing: true}).Create(&claim).Error; err != nil {
			return ErrRegistrationIPLimit
		}
		// MySQL can report one affected row on a duplicate with clientFoundRows.
		// A locking read observes the winning insert even under REPEATABLE READ.
		var stored RegistrationIPClaim
		if err := lockForUpdate(tx).Where("digest = ?", claim.Digest).Take(&stored).Error; err != nil {
			return ErrRegistrationIPLimit
		}
		if stored.Marker == claim.Marker {
			return user.InsertWithTx(tx, inviterID)
		}
	}

	// Only duplicate or unknown addresses need an exception. Read it from
	// the shared database, not a possibly stale per-instance option cache.
	var option Option
	err := lockForUpdate(tx).Where(&Option{Key: RegistrationIPLimitOption}).Limit(1).Find(&option).Error
	if err != nil || option.Key != RegistrationIPLimitOption || option.Value != "false" {
		return ErrRegistrationIPLimit
	}
	return user.InsertWithTx(tx, inviterID)
}
