terraform {
  required_providers {
    cloudflare = {
      source  = "cloudflare/cloudflare"
      version = "= 5.10.1"
    }
  }
}

# Apply with the existing state only after the WorkOS-protected Workers are live.
removed {
  from = cloudflare_zero_trust_access_application.planner
  lifecycle { destroy = true }
}

removed {
  from = cloudflare_zero_trust_access_policy.planner
  lifecycle { destroy = true }
}
